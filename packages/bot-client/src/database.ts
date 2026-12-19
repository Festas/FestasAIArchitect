import { chmodSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { Evolution } from "@festas/city-planner";
import { WorldArchive } from "@festas/world-brain";
import { TestExecutorJobSchema, type TestExecutorJob } from "@festas/shared";

export interface PlayerMemory {
  playerUuid: string;
  playerName: string;
  summary: string;
  recentInteractions: Array<{ role: "player" | "bot"; text: string; at: string }>;
}

export interface BudgetLimits {
  dailyBudgetMicrousd: number;
  dailyTokenBudget: number;
}

export interface UsageReservation {
  id: string;
  reservedMicrousd: number;
  reservedTokens: number;
}

export interface PlayerSuggestion {
  id: string;
  playerUuid: string;
  playerName: string;
  text: string;
  status: "pending" | "considered" | "rejected";
  createdAt: string;
}

export interface ExecutorLease {
  owner: string;
  fencingToken: number;
  expiresAtMs: number;
}

export interface ArchitectCellRow {
  i: number;
  j: number;
  state: "building" | "built" | "skipped" | "failed" | "partial" | "pending";
  kind: string;
  label: string;
  attempts: number;
  jobId: string | null;
  updatedAt: number;
}

interface RawArchitectCell {
  i: number; j: number; state: ArchitectCellRow["state"]; kind: string; label: string;
  attempts: number; job_id: string | null; updated_at: number;
}

function toArchitectCell(row: RawArchitectCell): ArchitectCellRow {
  return { i: row.i, j: row.j, state: row.state, kind: row.kind, label: row.label, attempts: row.attempts,
    jobId: row.job_id, updatedAt: row.updated_at };
}

export type ExecutorOperationState = "pending" | "intent" | "confirmed" | "conflict";
const MAX_EXECUTOR_LEASE_TTL_MS = 30_000;

export interface GigaRow {
  id: string; scope: string; status: string; name: string; meta: string; plan: string; terrain: string; raster: string;
  createdAt: number; updatedAt: number;
}
interface RawGiga {
  id: string; scope: string; status: string; name: string; meta: string; plan: string; terrain: string; raster: string;
  created_at: number; updated_at: number;
}
const toGiga = (r: RawGiga): GigaRow => ({ id: r.id, scope: r.scope, status: r.status, name: r.name, meta: r.meta, plan: r.plan,
  terrain: r.terrain, raster: r.raster, createdAt: r.created_at, updatedAt: r.updated_at });

export class BotDatabase {
  private readonly db: DatabaseSync;
  readonly world: WorldArchive;

  constructor(path: string) {
    const resolved = path === ":memory:" ? path : resolve(path);
    if (resolved !== ":memory:") mkdirSync(dirname(resolved), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(resolved);
    const schemaVersion = this.db.prepare("PRAGMA user_version").get() as { user_version: number };
    if (schemaVersion.user_version > 3) {
      this.db.close();
      throw new Error("SQLite database schema is newer than this bot supports");
    }
    this.migrateLegacySchema();
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS player_memories (
        player_uuid TEXT PRIMARY KEY,
        player_name TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        recent_interactions_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(recent_interactions_json)),
        updated_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS player_suggestions (
        id TEXT PRIMARY KEY,
        player_uuid TEXT NOT NULL,
        player_name TEXT NOT NULL,
        text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 1000),
        status TEXT NOT NULL CHECK(status IN ('pending', 'considered', 'rejected')),
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS player_suggestions_status_created
        ON player_suggestions(status, created_at);
      CREATE TABLE IF NOT EXISTS llm_usage_ledger (
        id TEXT PRIMARY KEY,
        utc_day TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        price_table_version TEXT NOT NULL,
        reserved_microusd INTEGER NOT NULL CHECK(reserved_microusd >= 0),
        actual_microusd INTEGER,
        reserved_tokens INTEGER NOT NULL CHECK(reserved_tokens >= 0),
        actual_tokens INTEGER,
        state TEXT NOT NULL CHECK(state IN ('reserved', 'settled', 'unknown'))
      );
      CREATE INDEX IF NOT EXISTS llm_usage_ledger_day ON llm_usage_ledger(utc_day, state);
      CREATE TABLE IF NOT EXISTS executor_jobs (
        job_id TEXT PRIMARY KEY,
        plan_json TEXT NOT NULL CHECK(json_valid(plan_json)),
        state TEXT NOT NULL CHECK(state IN ('executing', 'completed', 'paused')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS executor_operations (
        job_id TEXT NOT NULL REFERENCES executor_jobs(job_id) ON DELETE CASCADE,
        sequence INTEGER NOT NULL CHECK(sequence >= 0),
        state TEXT NOT NULL CHECK(state IN ('pending', 'intent', 'confirmed', 'conflict')),
        observed_state TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(job_id, sequence)
      );
      CREATE TABLE IF NOT EXISTS executor_fence (
        id INTEGER PRIMARY KEY CHECK(id = 1),
        token INTEGER NOT NULL CHECK(token >= 0)
      );
      INSERT OR IGNORE INTO executor_fence (id, token) VALUES (1, 0);
      CREATE TABLE IF NOT EXISTS architect_meta (
        key TEXT PRIMARY KEY CHECK(length(key) <= 64),
        value TEXT NOT NULL CHECK(length(value) <= 65536)
      );
      CREATE TABLE IF NOT EXISTS settlement_work (
        scope TEXT PRIMARY KEY,
        project TEXT NOT NULL CHECK(length(project) <= 1048576)
      );
      CREATE TABLE IF NOT EXISTS architect_cells (
        i INTEGER NOT NULL,
        j INTEGER NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('building', 'built', 'skipped', 'failed', 'partial', 'pending')),
        kind TEXT NOT NULL,
        label TEXT NOT NULL,
        attempts INTEGER NOT NULL CHECK(attempts >= 0),
        job_id TEXT,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (i, j)
      );
      CREATE TABLE IF NOT EXISTS executor_lease (
        id INTEGER PRIMARY KEY CHECK(id = 1),
        owner TEXT NOT NULL,
        fencing_token INTEGER NOT NULL,
        expires_at_ms INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS giga_projects (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        status TEXT NOT NULL,
        name TEXT NOT NULL,
        meta TEXT NOT NULL,
        plan TEXT NOT NULL DEFAULT '',
        terrain TEXT NOT NULL DEFAULT '',
        raster TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS giga_projects_scope ON giga_projects (scope, status);
    `);
    this.copyLegacyMemories();
    this.world = new WorldArchive(this.db);
    this.db.exec("PRAGMA user_version = 3");
    if (resolved !== ":memory:") chmodSync(dirname(resolved), 0o700);
    if (resolved !== ":memory:") chmodSync(resolved, 0o600);
  }

  private migrateLegacySchema(): void {
    const hasTable = (name: string): boolean => Boolean(this.db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?"
    ).get(name));
    const columns = (name: string): Set<string> => new Set(
      (this.db.prepare(`PRAGMA table_info(${name})`).all() as Array<{ name: string }>).map((column) => column.name)
    );

    if (hasTable("player_suggestions") && !columns("player_suggestions").has("player_name")) {
      this.db.exec("ALTER TABLE player_suggestions ADD COLUMN player_name TEXT NOT NULL DEFAULT ''");
    }
    if (!hasTable("llm_usage_ledger") && hasTable("llm_usage")) {
      this.db.exec("ALTER TABLE llm_usage RENAME TO llm_usage_ledger");
    }
    if (hasTable("llm_usage_ledger") && !columns("llm_usage_ledger").has("price_table_version")) {
      this.db.exec("ALTER TABLE llm_usage_ledger ADD COLUMN price_table_version TEXT NOT NULL DEFAULT 'legacy-unversioned'");
    }
  }

  private copyLegacyMemories(): void {
    const legacy = this.db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'conversation_memory'"
    ).get();
    if (!legacy) return;
    const rows = this.db.prepare(
      "SELECT player_uuid, summary, expires_at FROM conversation_memory"
    ).all() as Array<{ player_uuid: string; summary: string; expires_at: string }>;
    const now = new Date().toISOString();
    const insert = this.db.prepare(`
      INSERT OR IGNORE INTO player_memories
        (player_uuid, player_name, summary, recent_interactions_json, updated_at, expires_at)
      VALUES (?, '', ?, '[]', ?, ?)
    `);
    for (const row of rows) insert.run(row.player_uuid, row.summary, now, row.expires_at);
  }

  getMemory(playerUuid: string, now = new Date()): PlayerMemory {
    const nowIso = now.toISOString();
    this.db.prepare("DELETE FROM player_memories WHERE expires_at <= ?").run(nowIso);
    const row = this.db.prepare(`
      SELECT player_uuid, player_name, summary, recent_interactions_json
      FROM player_memories WHERE player_uuid = ?
    `).get(playerUuid) as {
      player_uuid: string;
      player_name: string;
      summary: string;
      recent_interactions_json: string;
    } | undefined;
    return row
      ? {
          playerUuid: row.player_uuid,
          playerName: row.player_name,
          summary: row.summary,
          recentInteractions: JSON.parse(row.recent_interactions_json) as PlayerMemory["recentInteractions"]
        }
      : { playerUuid, playerName: "", summary: "", recentInteractions: [] };
  }

  recordInteraction(
    playerUuid: string,
    playerName: string,
    role: "player" | "bot",
    text: string,
    now = new Date()
  ): void {
    const memory = this.getMemory(playerUuid, now);
    const interactions = [
      ...memory.recentInteractions,
      { role, text: text.slice(0, 500), at: now.toISOString() }
    ].slice(-8);
    const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
    this.db.prepare(`
      INSERT INTO player_memories (player_uuid, player_name, summary, recent_interactions_json, updated_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(player_uuid) DO UPDATE SET
        player_name = excluded.player_name,
        recent_interactions_json = excluded.recent_interactions_json,
        updated_at = excluded.updated_at,
        expires_at = excluded.expires_at
    `).run(playerUuid, playerName.slice(0, 64), memory.summary, JSON.stringify(interactions), now.toISOString(), expiresAt);
  }

  saveSuggestion(playerUuid: string, playerName: string, text: string, now = new Date()): string {
    const id = randomUUID();
    this.db.prepare(`
      INSERT INTO player_suggestions (id, player_uuid, player_name, text, status, created_at)
      VALUES (?, ?, ?, ?, 'pending', ?)
    `).run(id, playerUuid, playerName.slice(0, 64), text.trim().slice(0, 1000), now.toISOString());
    return id;
  }

  listSuggestions(playerUuid: string): PlayerSuggestion[] {
    const rows = this.db.prepare(`
      SELECT id, player_uuid, player_name, text, status, created_at
      FROM player_suggestions WHERE player_uuid = ? ORDER BY created_at
    `).all(playerUuid) as Array<{
      id: string;
      player_uuid: string;
      player_name: string;
      text: string;
      status: PlayerSuggestion["status"];
      created_at: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      playerUuid: row.player_uuid,
      playerName: row.player_name,
      text: row.text,
      status: row.status,
      createdAt: row.created_at
    }));
  }

  deletePlayerData(playerUuid: string): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("DELETE FROM player_memories WHERE player_uuid = ?").run(playerUuid);
      this.db.prepare("DELETE FROM player_suggestions WHERE player_uuid = ?").run(playerUuid);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** On the first split-key release, old positive-cost rows may have used the billed credential. */
  previousGeminiUsage(day:string) {
    const row = this.db.prepare(`SELECT COUNT(*) AS requests, COALESCE(SUM(reserved_tokens),0) AS tokens
      FROM llm_usage_ledger WHERE utc_day=? AND provider='gemini' AND reserved_microusd>0
      AND (state<>'settled' OR actual_tokens>0)`).get(day)!;
    return { requests:Number(row.requests),tokens:Number(row.tokens) };
  }

  reserveUsage(
    provider: string,
    model: string,
    priceTableVersion: string,
    reservedMicrousd: number,
    reservedTokens: number,
    limits: BudgetLimits,
    now = new Date()
  ): UsageReservation | undefined {
    if (!Number.isSafeInteger(reservedMicrousd) || reservedMicrousd < 0 ||
        !Number.isSafeInteger(reservedTokens) || reservedTokens <= 0) return undefined;
    const utcDay = now.toISOString().slice(0, 10);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const totals = this.db.prepare(`
        SELECT
          COALESCE(SUM(CASE WHEN state = 'settled' THEN actual_microusd ELSE reserved_microusd END), 0) AS cost,
          COALESCE(SUM(CASE WHEN state = 'settled' THEN actual_tokens ELSE reserved_tokens END), 0) AS tokens
        FROM llm_usage_ledger WHERE utc_day = ?
      `).get(utcDay) as { cost: number; tokens: number };
      if (totals.cost + reservedMicrousd > limits.dailyBudgetMicrousd ||
          totals.tokens + reservedTokens > limits.dailyTokenBudget) {
        this.db.exec("ROLLBACK");
        return undefined;
      }
      const id = randomUUID();
      this.db.prepare(`
        INSERT INTO llm_usage_ledger
          (id, utc_day, provider, model, price_table_version, reserved_microusd, reserved_tokens, state)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'reserved')
      `).run(id, utcDay, provider, model, priceTableVersion, reservedMicrousd, reservedTokens);
      this.db.exec("COMMIT");
      return { id, reservedMicrousd, reservedTokens };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  settleUsage(id: string, actualMicrousd: number, actualTokens: number): boolean {
    const result = this.db.prepare(`
      UPDATE llm_usage_ledger
      SET actual_microusd = ?, actual_tokens = ?, state = 'settled'
      WHERE id = ? AND state = 'reserved' AND ? >= 0 AND ? >= 0
    `).run(actualMicrousd, actualTokens, id, actualMicrousd, actualTokens);
    return Number(result.changes) === 1;
  }

  markUsageUnknown(id: string): void {
    this.db.prepare(`
      UPDATE llm_usage_ledger SET state = 'unknown' WHERE id = ? AND state = 'reserved'
    `).run(id);
  }

  acquireExecutorLease(owner: string, nowMs: number, ttlMs: number): ExecutorLease | undefined {
    if (!owner || owner.length > 128 || !Number.isSafeInteger(nowMs) ||
        !Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > MAX_EXECUTOR_LEASE_TTL_MS ||
        !Number.isSafeInteger(nowMs + ttlMs)) return undefined;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const current = this.db.prepare(
        "SELECT owner, fencing_token, expires_at_ms FROM executor_lease WHERE id = 1"
      ).get() as { owner: string; fencing_token: number; expires_at_ms: number } | undefined;
      if (current && current.expires_at_ms > nowMs) {
        this.db.exec("ROLLBACK");
        return undefined;
      }
      const fence = this.db.prepare("SELECT token FROM executor_fence WHERE id = 1").get() as { token: number };
      const fencingToken = fence.token + 1;
      if (!Number.isSafeInteger(fencingToken)) throw new Error("Executor fencing token exhausted");
      const expiresAtMs = nowMs + ttlMs;
      this.db.prepare("UPDATE executor_fence SET token = ? WHERE id = 1").run(fencingToken);
      this.db.prepare(`
        INSERT INTO executor_lease (id, owner, fencing_token, expires_at_ms)
        VALUES (1, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET owner = excluded.owner,
          fencing_token = excluded.fencing_token, expires_at_ms = excluded.expires_at_ms
      `).run(owner, fencingToken, expiresAtMs);
      this.db.exec("COMMIT");
      return { owner, fencingToken, expiresAtMs };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  renewExecutorLease(lease: ExecutorLease, nowMs: number, ttlMs: number): ExecutorLease | undefined {
    if (!Number.isSafeInteger(nowMs) || !Number.isSafeInteger(ttlMs) ||
        ttlMs < 1 || ttlMs > MAX_EXECUTOR_LEASE_TTL_MS || !Number.isSafeInteger(nowMs + ttlMs)) return undefined;
    const expiresAtMs = nowMs + ttlMs;
    const result = this.db.prepare(`
      UPDATE executor_lease SET expires_at_ms = ?
      WHERE id = 1 AND owner = ? AND fencing_token = ? AND expires_at_ms > ?
    `).run(expiresAtMs, lease.owner, lease.fencingToken, nowMs);
    return Number(result.changes) === 1 ? { ...lease, expiresAtMs } : undefined;
  }

  isExecutorLeaseValid(lease: ExecutorLease, nowMs: number): boolean {
    return Boolean(this.db.prepare(`
      SELECT 1 FROM executor_lease
      WHERE id = 1 AND owner = ? AND fencing_token = ? AND expires_at_ms > ?
    `).get(lease.owner, lease.fencingToken, nowMs));
  }

  releaseExecutorLease(lease: ExecutorLease, nowMs: number): void {
    this.db.prepare(`
      UPDATE executor_lease SET expires_at_ms = ?
      WHERE id = 1 AND owner = ? AND fencing_token = ?
    `).run(nowMs, lease.owner, lease.fencingToken);
  }

  saveExecutorJob(jobId: string, planJson: string, operationCount: number, lease: ExecutorLease, now: Date): void {
    if (!Number.isSafeInteger(operationCount) || operationCount < 1) throw new Error("Invalid executor operation count");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (!this.isExecutorLeaseValid(lease, now.getTime())) throw new Error("Executor lease is no longer valid");
      const existing = this.db.prepare("SELECT plan_json FROM executor_jobs WHERE job_id = ?").get(jobId) as
        { plan_json: string } | undefined;
      if (existing && existing.plan_json !== planJson) throw new Error("Persisted executor job does not match the approved plan");
      this.db.prepare(`
        INSERT INTO executor_jobs (job_id, plan_json, state, created_at, updated_at)
        VALUES (?, ?, 'executing', ?, ?)
        ON CONFLICT(job_id) DO UPDATE SET state = 'executing', updated_at = excluded.updated_at
      `).run(jobId, planJson, now.toISOString(), now.toISOString());
      const insert = this.db.prepare(`
        INSERT OR IGNORE INTO executor_operations (job_id, sequence, state, updated_at)
        VALUES (?, ?, 'pending', ?)
      `);
      for (let sequence = 0; sequence < operationCount; sequence += 1) {
        insert.run(jobId, sequence, now.toISOString());
      }
      const storedCount = this.db.prepare(
        "SELECT COUNT(*) AS count FROM executor_operations WHERE job_id = ?"
      ).get(jobId) as { count: number };
      if (storedCount.count !== operationCount) throw new Error("Persisted executor operation count does not match the job");
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  getExecutorOperation(jobId: string, sequence: number): { state: ExecutorOperationState; observedState: string | null } | undefined {
    const row = this.db.prepare(`
      SELECT state, observed_state FROM executor_operations WHERE job_id = ? AND sequence = ?
    `).get(jobId, sequence) as { state: ExecutorOperationState; observed_state: string | null } | undefined;
    return row && { state: row.state, observedState: row.observed_state };
  }

  setExecutorOperationState(
    jobId: string,
    sequence: number,
    state: ExecutorOperationState,
    observedState: string | null,
    lease: ExecutorLease,
    now: Date
  ): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (!this.isExecutorLeaseValid(lease, now.getTime())) throw new Error("Executor lease is no longer valid");
      const result = this.db.prepare(`
        UPDATE executor_operations SET state = ?, observed_state = ?, updated_at = ?
        WHERE job_id = ? AND sequence = ?
      `).run(state, observedState, now.toISOString(), jobId, sequence);
      if (Number(result.changes) !== 1) throw new Error("Executor operation state could not be updated");
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  setExecutorJobState(
    jobId: string,
    state: "executing" | "completed" | "paused",
    lease: ExecutorLease,
    now: Date
  ): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (!this.isExecutorLeaseValid(lease, now.getTime())) throw new Error("Executor lease is no longer valid");
      const result = this.db.prepare("UPDATE executor_jobs SET state = ?, updated_at = ? WHERE job_id = ?")
        .run(state, now.toISOString(), jobId);
      if (Number(result.changes) !== 1) throw new Error("Executor job is missing");
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  getActiveExecutorJob(nowMs = Date.now()): TestExecutorJob | undefined {
    if (!Number.isSafeInteger(nowMs)) return undefined;
    const lease = this.db.prepare(
      "SELECT 1 FROM executor_lease WHERE id = 1 AND expires_at_ms > ?"
    ).get(nowMs);
    if (!lease) return undefined;
    const rows = this.db.prepare(`
      SELECT job_id, plan_json FROM executor_jobs
      WHERE state = 'executing' ORDER BY updated_at DESC LIMIT 2
    `).all() as Array<{ job_id: string; plan_json: string }>;
    if (rows.length !== 1) return undefined;
    try {
      const job = TestExecutorJobSchema.parse(JSON.parse(rows[0]!.plan_json));
      return job.jobId === rows[0]!.job_id ? job : undefined;
    } catch {
      return undefined;
    }
  }

  getArchitectMeta(key: string): string | undefined {
    const row = this.db.prepare("SELECT value FROM architect_meta WHERE key = ?").get(key) as { value: string } | undefined;
    return row?.value;
  }

  reserveCharterSurvey(key: string, now: number, next: number): boolean {
    const result = this.db.prepare(`
      INSERT INTO architect_meta (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
      WHERE CAST(architect_meta.value AS INTEGER) <= ?
    `).run(key, String(next), now);
    return result.changes === 1;
  }

  evolution(scope: string): Evolution {
    return new Evolution(this.db, scope);
  }

  /** Gigabuild projects: compact metadata plus the heavy blobs (plan, terrain, graded raster) that exceed the meta limit. */
  putGiga(row: GigaRow): void {
    this.db.prepare(`INSERT INTO giga_projects (id, scope, status, name, meta, plan, terrain, raster, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET status = excluded.status, name = excluded.name, meta = excluded.meta, plan = excluded.plan,
        terrain = excluded.terrain, raster = excluded.raster, updated_at = excluded.updated_at`)
      .run(row.id, row.scope, row.status, row.name, row.meta, row.plan, row.terrain, row.raster, row.createdAt, row.updatedAt);
  }

  /** Light update that leaves the blobs alone. */
  setGigaMeta(id: string, status: string, meta: string, now: number): void {
    this.db.prepare("UPDATE giga_projects SET status = ?, meta = ?, updated_at = ? WHERE id = ?").run(status, meta, now, id);
  }

  getGiga(id: string): GigaRow | undefined {
    const row = this.db.prepare("SELECT * FROM giga_projects WHERE id = ?").get(id) as RawGiga | undefined;
    return row && toGiga(row);
  }

  /** The project being worked on (at most one is active per scope), oldest first. */
  activeGiga(scope: string): GigaRow | undefined {
    const row = this.db.prepare(`SELECT * FROM giga_projects WHERE scope = ? AND status IN ('scouting','planning','building')
      ORDER BY created_at LIMIT 1`).get(scope) as RawGiga | undefined;
    return row && toGiga(row);
  }

  /** Whether a gigabuild row of the scope has this status; reads no project state, so it is cheap enough for every tick. */
  hasGiga(scope: string, status: string): boolean {
    return this.db.prepare("SELECT 1 FROM giga_projects WHERE scope = ? AND status = ? LIMIT 1").get(scope, status) !== undefined;
  }

  listGiga(scope: string): Pick<GigaRow, "id" | "status" | "name" | "meta" | "createdAt" | "updatedAt">[] {
    return (this.db.prepare("SELECT id, status, name, meta, created_at, updated_at FROM giga_projects WHERE scope = ? ORDER BY created_at")
      .all(scope) as unknown as Pick<RawGiga, "id" | "status" | "name" | "meta" | "created_at" | "updated_at">[]).map(r => ({
      id: r.id, status: r.status, name: r.name, meta: r.meta, createdAt: r.created_at, updatedAt: r.updated_at }));
  }

  settlementWork(scope: string): string | undefined {
    const row = this.db.prepare("SELECT project FROM settlement_work WHERE scope=?").get(scope);
    return row && String(row.project);
  }

  setSettlementWork(scope: string, project?: string): void {
    if (project) this.db.prepare("INSERT INTO settlement_work VALUES (?, ?)").run(scope, project);
    else this.db.prepare("DELETE FROM settlement_work WHERE scope=?").run(scope);
  }

  transaction<T>(write: () => T): T {
    this.db.exec("SAVEPOINT settlement_job");
    try {
      const result = write();
      this.db.exec("RELEASE settlement_job");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK TO settlement_job; RELEASE settlement_job");
      throw error;
    }
  }

  setArchitectMeta(key: string, value: string): void {
    this.db.prepare("INSERT INTO architect_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(key, value);
  }

  getArchitectCell(i: number, j: number): ArchitectCellRow | undefined {
    const row = this.db.prepare("SELECT * FROM architect_cells WHERE i = ? AND j = ?").get(i, j) as RawArchitectCell | undefined;
    return row ? toArchitectCell(row) : undefined;
  }

  putArchitectCell(cell: ArchitectCellRow): void {
    this.db.prepare(`
      INSERT INTO architect_cells (i, j, state, kind, label, attempts, job_id, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(i, j) DO UPDATE SET state = excluded.state, kind = excluded.kind, label = excluded.label,
        attempts = excluded.attempts, job_id = excluded.job_id, updated_at = excluded.updated_at
    `).run(cell.i, cell.j, cell.state, cell.kind, cell.label, cell.attempts, cell.jobId, cell.updatedAt);
  }

  deleteArchitectCell(i: number, j: number): void {
    this.db.prepare("DELETE FROM architect_cells WHERE i = ? AND j = ?").run(i, j);
  }

  listArchitectCells(): ArchitectCellRow[] {
    return (this.db.prepare("SELECT * FROM architect_cells").all() as unknown as RawArchitectCell[]).map(toArchitectCell);
  }

  legacyPlots(scope:string, i:number, j:number, radius:number) {
    return this.db.prepare(`SELECT c.i,c.j,c.kind,c.label,c.state,m.value FROM architect_cells c
      JOIN architect_meta m ON m.key=? || 'house:' || c.i || ',' || c.j
      WHERE c.i BETWEEN ? AND ? AND c.j BETWEEN ? AND ? AND c.state IN ('built','partial')
        AND (c.label GLOB 'house-*' OR c.label GLOB 'design-*') AND m.value<>''
        AND NOT EXISTS (SELECT 1 FROM world_constructs w WHERE w.scope=? AND w.i=c.i AND w.j=c.j
          AND w.disposition IN ('active','partial','ruin'))
      ORDER BY c.updated_at,c.i,c.j`).all(scope,i-radius,i+radius,j-radius,j+radius,scope)
      .map(r => ({ i:Number(r.i),j:Number(r.j),kind:String(r.kind),label:String(r.label),state:r.state,recipe:String(r.value) }));
  }

  close(): void {
    this.db.close();
  }
}

export function estimateMicrousd(inputTokens: number, outputTokens: number, inputRate: number, outputRate: number): number {
  return Math.ceil(inputTokens * inputRate + outputTokens * outputRate);
}
