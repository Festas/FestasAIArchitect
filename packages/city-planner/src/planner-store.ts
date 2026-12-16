/**
 * Isolated planner SQLite contract v1. The dedicated database and its directory
 * must be private to trusted application code. It is not an executor approval,
 * verifier, scheduler, public feed, or runtime activation.
 *
 * A reservation excludes all other projects until confirmed completion or an
 * explicit operator abandonment of a paused, unplanned project; pause retains
 * it. Planned projects cannot be abandoned because executor state may be unknown.
 * claimPlanningTick must precede each planning cycle, which may
 * include bounded replans. It uses the system clock and persists even on failure.
 * The application must protect the clock and route every cycle through it;
 * each model call separately requires budget and retry controls.
 * saveValidatedPlan persists a caller-validated verifier job and checks its
 * canonical hash; it does not itself validate the full job or grant execution.
 * Only the trusted executor source can attest completion. Filesystem/DB writers
 * and the injected source are part of the trust boundary.
 *
 * Chronicle text is fixed and contains no executor-provided text. IDs, hashes,
 * and timestamps remain private metadata. Entries are retained for the database
 * lifetime; per-entry deletion is deliberately unsupported to preserve replay
 * protection. To retire data, stop all users, securely destroy the database,
 * WAL/SHM and all backups under the operator's retention policy. Destruction
 * also destroys replay protection: do not reconnect a fresh store to the old
 * executor history without a separate, durable replay/identity migration.
 */
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface ProjectBinding {
  projectId: string;
  jobId: string;
  planHash: string;
}

export interface ExecutorConfirmation extends ProjectBinding {
  confirmationId: string;
  outcome: "completed";
}

/**
 * Trusted composition-root dependency, never implemented by chat, a model, or a request.
 * It must query durable authoritative executor state and return only actual completion.
 * The store verifies the returned binding and replay identity, not executor provenance.
 */
export interface ExecutorConfirmationSource {
  findConfirmation(binding: Readonly<ProjectBinding>): Promise<ExecutorConfirmation | null>;
}

export interface PlannerProject {
  projectId: string;
  state: "reserved" | "planned" | "paused" | "completed" | "abandoned";
  jobId: string | null;
  planJson: string | null;
  planHash: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChronicleEntry extends ExecutorConfirmation {
  summary: string;
  createdAt: string;
}

type ProjectRow = {
  project_id: string; state: PlannerProject["state"]; job_id: string | null;
  plan_json: string | null; plan_hash: string | null; created_at: string; updated_at: string;
};
type ChronicleRow = {
  project_id: string; job_id: string; plan_hash: string; confirmation_id: string;
  summary: string; created_at: string;
};

function identifier(value: unknown): asserts value is string {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)) {
    throw new Error("Invalid identifier");
  }
}

function canonicalize(value: unknown): string {
  if (typeof value === "number" && !Number.isFinite(value)) throw new Error("Invalid JSON number");
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonicalize(record[key])}`).join(",")}}`;
}

function secureDatabasePath(path: string): string {
  if (typeof path !== "string" || !path || path === ":memory:" || path.includes("\0")) throw new Error("Persistent database path required");
  const resolved = resolve(path);
  const dir = lstatSync(dirname(resolved));
  if (!dir.isDirectory() || (dir.mode & 0o077) !== 0 || (process.getuid && dir.uid !== process.getuid())) {
    throw new Error("Database directory must be private and owned by this process");
  }
  let fd: number;
  try {
    fd = openSync(resolved, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    fd = openSync(resolved, constants.O_RDWR | constants.O_NOFOLLOW);
  }
  try {
    const file = fstatSync(fd);
    if (!file.isFile() || file.nlink !== 1 || (file.mode & 0o077) !== 0 || (process.getuid && file.uid !== process.getuid())) {
      throw new Error("Database file must be private and owned by this process");
    }
  } finally { closeSync(fd); }
  return resolved;
}

/** Separate v1 planner database; only trusted application code may construct this store. */
export class PlannerStore {
  private readonly db: DatabaseSync;
  private readonly source: ExecutorConfirmationSource;

  constructor(path: string, source: ExecutorConfirmationSource) {
    if (!source || typeof source.findConfirmation !== "function") throw new Error("Trusted executor confirmation source required");
    this.source = source;
    this.db = new DatabaseSync(secureDatabasePath(path));
    try {
      this.db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
      this.transaction(() => {
        const version = (this.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
        const appId = (this.db.prepare("PRAGMA application_id").get() as { application_id: number }).application_id;
        if (version === 0) {
          if (appId !== 0) throw new Error("Not a planner database");
          const existing = this.db.prepare("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' LIMIT 1").get();
          if (existing) throw new Error("Not an empty planner database");
          this.db.exec(`
            CREATE TABLE planner_projects (
              project_id TEXT PRIMARY KEY, state TEXT NOT NULL CHECK(state IN ('reserved','planned','paused','completed','abandoned')),
              job_id TEXT UNIQUE, plan_json TEXT, plan_hash TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
              CHECK ((job_id IS NULL AND plan_json IS NULL AND plan_hash IS NULL) OR
                     (job_id IS NOT NULL AND plan_json IS NOT NULL AND plan_hash IS NOT NULL))
            );
            CREATE UNIQUE INDEX planner_one_active ON planner_projects ((1)) WHERE state IN ('reserved','planned','paused');
            CREATE TABLE planner_tick (
              id INTEGER PRIMARY KEY CHECK(id=1), last_ms INTEGER NOT NULL CHECK(last_ms >= 0)
            );
            CREATE TABLE planner_chronicle (
              confirmation_id TEXT PRIMARY KEY, project_id TEXT NOT NULL UNIQUE REFERENCES planner_projects(project_id),
              job_id TEXT NOT NULL, plan_hash TEXT NOT NULL, summary TEXT NOT NULL, created_at TEXT NOT NULL
            );
            CREATE TRIGGER planner_chronicle_no_update BEFORE UPDATE ON planner_chronicle
              BEGIN SELECT RAISE(ABORT, 'chronicle is immutable'); END;
            CREATE TRIGGER planner_chronicle_no_delete BEFORE DELETE ON planner_chronicle
              BEGIN SELECT RAISE(ABORT, 'chronicle is immutable'); END;
            CREATE TRIGGER planner_chronicle_no_replace BEFORE INSERT ON planner_chronicle
              WHEN EXISTS (SELECT 1 FROM planner_chronicle WHERE confirmation_id=NEW.confirmation_id OR project_id=NEW.project_id)
              BEGIN SELECT RAISE(ABORT, 'chronicle is immutable'); END;
            PRAGMA application_id = 1179668803;
            PRAGMA user_version = 1;
          `);
        } else if (version !== 1 || appId !== 1179668803) throw new Error("Unsupported planner database");
      });
      this.db.exec("PRAGMA journal_mode = WAL;");
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  /** Claim immediately before each planning cycle; a failed cycle still consumes the tick. */
  claimPlanningTick(): boolean {
    return this.transaction(() => {
      const now = Date.now();
      if (!Number.isSafeInteger(now) || now < 0) throw new Error("Invalid system clock");
      const row = this.db.prepare("SELECT last_ms FROM planner_tick WHERE id=1").get() as { last_ms: number } | undefined;
      if (row && (!Number.isSafeInteger(row.last_ms) || now < row.last_ms || now - row.last_ms < 1_200_000)) return false;
      this.db.prepare("INSERT INTO planner_tick(id,last_ms) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET last_ms=excluded.last_ms")
        .run(now);
      return true;
    });
  }

  private transaction<T>(operation: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  reserveProject(projectId: string): "reserved" | "already-reserved" {
    identifier(projectId);
    return this.transaction(() => {
      const existing = this.getProject(projectId);
      if (existing) {
        if (existing.state === "reserved") return "already-reserved";
        throw new Error("Project ID already used");
      }
      const now = new Date().toISOString();
      this.db.prepare("INSERT INTO planner_projects(project_id, state, created_at, updated_at) VALUES (?, 'reserved', ?, ?)")
        .run(projectId, now, now);
      return "reserved";
    });
  }

  /** Caller must independently validate the plan; persistence is not execution approval. */
  saveValidatedPlan(projectId: string, plan: { jobId: string; planJson: string }): { planHash: string } {
    identifier(projectId);
    if (!plan || typeof plan !== "object") throw new Error("Invalid plan");
    identifier(plan.jobId);
    if (typeof plan.planJson !== "string" || Buffer.byteLength(plan.planJson, "utf8") > 65_536) throw new Error("Invalid plan JSON");
    let parsed: unknown;
    try { parsed = JSON.parse(plan.planJson); } catch { throw new Error("Invalid plan JSON"); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid plan JSON");
    const { planHash: claimedHash, approvalExpiresAt: _expiry, ...content } = parsed as Record<string, unknown>;
    if (content.projectId !== projectId || content.jobId !== plan.jobId ||
        typeof claimedHash !== "string" || !/^[a-f0-9]{64}$/.test(claimedHash)) {
      throw new Error("Plan binding mismatch");
    }
    const hash = createHash("sha256").update(canonicalize(content)).digest("hex");
    if (hash !== claimedHash) throw new Error("Verifier plan hash mismatch");
    return this.transaction(() => {
      const project = this.getProject(projectId);
      if (!project) throw new Error("Unknown project");
      if (project.state === "planned" && project.jobId === plan.jobId && project.planJson === plan.planJson) return { planHash: hash };
      if (project.state !== "reserved") throw new Error("Project cannot accept a plan");
      this.db.prepare("UPDATE planner_projects SET state='planned', job_id=?, plan_json=?, plan_hash=?, updated_at=? WHERE project_id=?")
        .run(plan.jobId, plan.planJson, hash, new Date().toISOString(), projectId);
      return { planHash: hash };
    });
  }

  pauseProject(projectId: string): void {
    identifier(projectId);
    this.transaction(() => {
      const project = this.getProject(projectId);
      if (!project || project.state === "completed" || project.state === "abandoned") throw new Error("Project cannot be paused");
      if (project.state !== "paused") this.db.prepare("UPDATE planner_projects SET state='paused', updated_at=? WHERE project_id=?")
        .run(new Date().toISOString(), projectId);
    });
  }

  /** Explicit trusted operator action; never abandon a potentially executable plan. */
  abandonUnplannedProject(projectId: string): void {
    identifier(projectId);
    this.transaction(() => {
      const project = this.getProject(projectId);
      if (project?.state === "abandoned") return;
      if (!project || project.state !== "paused" || project.jobId !== null) throw new Error("Project cannot be abandoned");
      this.db.prepare("UPDATE planner_projects SET state='abandoned', updated_at=? WHERE project_id=?")
        .run(new Date().toISOString(), projectId);
    });
  }

  resumeProject(projectId: string): void {
    identifier(projectId);
    this.transaction(() => {
      const project = this.getProject(projectId);
      if (!project || project.state !== "paused") throw new Error("Project is not paused");
      this.db.prepare("UPDATE planner_projects SET state=?, updated_at=? WHERE project_id=?")
        .run(project.jobId === null ? "reserved" : "planned", new Date().toISOString(), projectId);
    });
  }

  getProject(projectId: string): PlannerProject | null {
    identifier(projectId);
    const row = this.db.prepare("SELECT * FROM planner_projects WHERE project_id=?").get(projectId) as ProjectRow | undefined;
    return row ? {
      projectId: row.project_id, state: row.state, jobId: row.job_id, planJson: row.plan_json,
      planHash: row.plan_hash, createdAt: row.created_at, updatedAt: row.updated_at,
    } : null;
  }

  async recordConfirmation(projectId: string): Promise<"recorded" | "already-recorded" | "unconfirmed"> {
    identifier(projectId);
    const project = this.getProject(projectId);
    if (!project || !project.jobId || !project.planHash || (project.state !== "planned" && project.state !== "completed")) {
      throw new Error("Project has no confirmable plan");
    }
    const binding = Object.freeze({ projectId, jobId: project.jobId, planHash: project.planHash });
    const result = await this.source.findConfirmation(binding);
    if (result === null) return "unconfirmed";
    if (!result || typeof result !== "object") throw new Error("Invalid executor confirmation");
    identifier(result.confirmationId);
    if (result.projectId !== binding.projectId || result.jobId !== binding.jobId || result.planHash !== binding.planHash ||
        result.outcome !== "completed") {
      throw new Error("Invalid executor confirmation");
    }
    return this.transaction(() => {
      const current = this.getProject(projectId);
      if (!current || current.jobId !== binding.jobId || current.planHash !== binding.planHash) throw new Error("Plan changed");
      const prior = this.db.prepare("SELECT * FROM planner_chronicle WHERE project_id=? OR confirmation_id=?")
        .all(projectId, result.confirmationId) as ChronicleRow[];
      if (prior.length) {
        const row = prior[0];
        if (prior.length === 1 && current.state === "completed" && row.project_id === projectId &&
            row.confirmation_id === result.confirmationId && row.job_id === binding.jobId &&
            row.plan_hash === binding.planHash && row.summary === "Project completed.") return "already-recorded";
        throw new Error("Conflicting confirmation replay");
      }
      if (current.state !== "planned") throw new Error("Project cannot be confirmed");
      const now = new Date().toISOString();
      this.db.prepare("INSERT INTO planner_chronicle(confirmation_id, project_id, job_id, plan_hash, summary, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(result.confirmationId, projectId, binding.jobId, binding.planHash, "Project completed.", now);
      this.db.prepare("UPDATE planner_projects SET state='completed', updated_at=? WHERE project_id=?").run(now, projectId);
      return "recorded";
    });
  }

  listChronicle(limit: number): ChronicleEntry[] {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("Invalid chronicle limit");
    return (this.db.prepare("SELECT * FROM planner_chronicle ORDER BY rowid DESC LIMIT ?").all(limit) as ChronicleRow[])
      .map(row => ({
        projectId: row.project_id, jobId: row.job_id, planHash: row.plan_hash, confirmationId: row.confirmation_id,
        outcome: "completed" as const, summary: row.summary, createdAt: row.created_at,
      }));
  }

  close(): void { this.db.close(); }
}
