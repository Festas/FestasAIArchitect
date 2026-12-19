import { createHash, randomUUID } from "node:crypto";
import { surveySite, type SiteSurvey } from "@festas/city-planner";
import {
  RedisBridgeError,
  TerrainSnapshotSchema,
  VolumeSnapshotSchema,
  type AtlasPublishRequest,
  type AtlasResult,
  type BridgeResponse,
  type BuildApplyRequest,
  type BuildStampRequest,
  type LivingBuildRequest,
  type BuildResult,
  type WorldResult
} from "@festas/shared";
import {
  CELL_SIZE,
  cellOrigin,
  designCell,
  hash32,
  surveyCell,
  type CellKind,
  type CellSurvey
} from "./architect-city.js";
import type { PresenceSite } from "./bot-presence.js";
import { PROJECT_BATCH_MAX_VOLUME } from "./project-batch.js";

export interface ArchitectBridge {
  request(input: unknown): Promise<BridgeResponse>;
  getSnapshot<T>(snapshotKey: string, validator: { parse(input: unknown): T }): Promise<T>;
  applyBuild(input: unknown, maxVolume?: number): Promise<BuildResult>;
  publishAtlas?(input: unknown): Promise<AtlasResult>;
  /** Read-only surveys of the generated world and Chunky pre-generation; no bot has to stand nearby. */
  worldQuery?(input: unknown): Promise<WorldResult>;
}

export type CellState = "building" | "built" | "skipped" | "failed" | "partial" | "pending";

export interface CellRecord {
  i: number;
  j: number;
  state: CellState;
  kind: string;
  label: string;
  attempts: number;
  jobId: string | null;
  updatedAt: number;
}

export interface ArchitectStore {
  getMeta(key: string): string | undefined;
  setMeta(key: string, value: string): void;
  getCell(i: number, j: number): CellRecord | undefined;
  putCell(record: CellRecord): void;
  listCells(): CellRecord[];
}

export interface ArchitectZone { minX: number; maxX: number; minZ: number; maxZ: number }


export interface CityArchitectOptions {
  world: string;
  presenceWorld: string;
  zone: ArchitectZone;
  maxRadiusCells: number;
  bridge: ArchitectBridge;
  store: ArchitectStore;
  now?: () => number;
  log?: (message: string) => void;
  announce?: (message: string) => void;
}

export type StepOutcome =
  | "built" | "skipped" | "retry" | "paused" | "failed" | "partial"
  | "idle" | "not-loaded" | "bridge-unavailable" | "busy";

const MAX_ATTEMPTS = 3;
const MAX_SURVEYS_PER_STEP = 2;
const MAX_BUILD_VOLUME = 262_144;
const RETRYABLE = new Set(["TPS", "PLAYER_PRESENT", "UNLOADED", "TIMEOUT", "LIMIT", "CLAIMS_UNKNOWN"]);

const claimReasons = new Map([
  ["Physical actions disabled", "disabled-or-paused"],
  ["Physical actions paused", "paused"],
  ["Physical actions unavailable", "bot-or-bridge-unavailable"],
  ["Point not authorized", "point-not-authorized"]
]);

export class SnapshotUnavailable extends Error {
  constructor(readonly code: string, readonly reason?: string) { super(`Snapshot unavailable: ${code}`); }
}

/**
 * Autonomous, deterministic city development. Each step picks the next cell of a spiral city
 * plan around a self-chosen plaza, surveys it through the bridge, designs it and applies it
 * through the guarded `build.apply` path. No LLM output is involved in any coordinate.
 */
export class CityArchitect {
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private busy = false;
  private site: PresenceSite | undefined;

  constructor(private readonly options: CityArchitectOptions) {
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (message => console.info(message));
    if (!Number.isSafeInteger(options.maxRadiusCells) || options.maxRadiusCells < 1 || options.maxRadiusCells > 12) {
      throw new Error("Architect radius must be between 1 and 12 cells");
    }
    for (const record of options.store.listCells()) {
      // A build interrupted by a crash is never blindly repeated; the bridge journal allows undo.
      if (record.state === "building") options.store.putCell({ ...record, state: "partial", updatedAt: this.now() });
    }
  }

  activeSite(): PresenceSite | undefined {
    return this.site;
  }

  async surveyFoundingSite(x: number, z: number, minY = -64, maxY = 319): Promise<SiteSurvey> {
    const { minX, maxX, minZ, maxZ } = this.options.zone;
    if (!Number.isFinite(x) || !Number.isFinite(z) || Math.floor(x) < minX || x >= maxX + 1 ||
        Math.floor(z) < minZ || z >= maxZ + 1) throw new Error("Founding site is outside the configured zone");
    const min: [number, number, number] = [Math.max(minX, Math.floor(x) - 5), minY, Math.max(minZ, Math.floor(z) - 5)];
    const max: [number, number, number] = [Math.min(maxX, min[0] + 11), maxY, Math.min(maxZ, min[2] + 11)];
    const terrain = await this.snapshot("terrain", min, max, TerrainSnapshotSchema);
    const volume = await this.snapshot("volume", min, max, VolumeSnapshotSchema);
    const bounds = JSON.stringify({ world: this.options.world, min, max });
    const matches = (snapshot: typeof terrain | typeof volume) => JSON.stringify({
      world: snapshot.bounds.world, min: snapshot.bounds.min, max: snapshot.bounds.max
    }) === bounds;
    const now = Date.now();
    if (![terrain, volume].every(s => matches(s) && Date.parse(s.capturedAt) <= now &&
        Date.parse(s.capturedAt) >= now - 5_000) || terrain.claimRevision !== volume.claimRevision) {
      throw new Error("Founding snapshots do not agree");
    }
    const materials = new Set<string>();
    const height = max[1] - min[1] + 1;
    const depth = max[2] - min[2] + 1;
    for (const column of terrain.columns) {
      if (column.claim !== "allowed") continue;
      const start = ((column.x - min[0]) * depth + column.z - min[2]) * height;
      // Include the surface and shallow deposits, not a census of inaccessible underground blocks.
      for (let y = Math.max(min[1], column.surfaceY - 16); y <= Math.min(max[1], column.surfaceY + 10); y++) {
        const index = volume.indices[start + y - min[1]];
        const material = index === undefined ? undefined : volume.palette[index];
        if (material !== undefined) materials.add(material);
      }
    }
    return surveySite(terrain, [...materials]);
  }

  center(): [number, number] | undefined {
    const value = this.options.store.getMeta("center");
    if (!value) return undefined;
    const [i, j] = value.split(",").map(Number);
    return Number.isSafeInteger(i) && Number.isSafeInteger(j) ? [i!, j!] : undefined;
  }

  async step(botX: number, botZ: number): Promise<StepOutcome> {
    if (this.busy) return "busy";
    this.busy = true;
    try {
      return await this.runStep(botX, botZ);
    } catch (error) {
      if (error instanceof RedisBridgeError || (error instanceof Error && /Redis/.test(error.message))) {
        this.log(`Architect bridge unavailable (${bridgeErrorCategory(error)})`);
        return "bridge-unavailable";
      }
      this.log("Architect step failed");
      return "failed";
    } finally {
      this.busy = false;
    }
  }

  private async runStep(botX: number, botZ: number): Promise<StepOutcome> {
    const botCell: [number, number] = [Math.round(botX / CELL_SIZE), Math.round(botZ / CELL_SIZE)];
    this.log(`Architect bot cell ${botCell[0]},${botCell[1]}${this.inZone(botCell[0], botCell[1]) ? "" : " outside zone"}`);
    const center = this.center();
    if (!center) return this.foundCity(botCell);
    const candidates = this.candidates(center, botCell);
    if (candidates.length === 0) return "idle";
    let outcome: StepOutcome = "idle";
    for (const [i, j] of candidates.slice(0, MAX_SURVEYS_PER_STEP)) {
      const ring = Math.max(Math.abs(i - center[0]), Math.abs(j - center[1]));
      const kind: CellKind = hash32(i, j, 0x9a7d) % 100 < 22 ? "garden" : "house";
      outcome = await this.developCell(i, j, ring, kind);
      if (outcome !== "not-loaded" && outcome !== "skipped") return outcome;
    }
    return outcome;
  }

  private async foundCity(botCell: [number, number]): Promise<StepOutcome> {
    const rejected = new Set((this.options.store.getMeta("plaza-rejected") ?? "").split(";").filter(Boolean));
    const radius = this.options.maxRadiusCells;
    const cells: Array<[number, number]> = [];
    for (let di = -radius; di <= radius; di += 1) {
      for (let dj = -radius; dj <= radius; dj += 1) {
        const cell: [number, number] = [botCell[0] + di, botCell[1] + dj];
        if (di === 0 && dj === 0) continue;
        if (this.inZone(cell[0], cell[1]) && !rejected.has(cell.join(","))) cells.push(cell);
      }
    }
    cells.sort((a, b) => distance(a, botCell) - distance(b, botCell) || a[0] - b[0] || a[1] - b[1]);
    let outcome: StepOutcome = "idle";
    for (const [i, j] of cells.slice(0, MAX_SURVEYS_PER_STEP)) {
      outcome = await this.developCell(i, j, 0, "plaza");
      if (outcome === "built") {
        this.options.store.setMeta("center", `${i},${j}`);
        this.log("Architect founded city center");
        return outcome;
      }
      if (outcome === "skipped") {
        rejected.add(`${i},${j}`);
        this.options.store.setMeta("plaza-rejected", [...rejected].join(";"));
        continue;
      }
      if (outcome !== "not-loaded") return outcome;
    }
    return outcome;
  }

  private candidates(center: [number, number], botCell: [number, number]): Array<[number, number]> {
    const result: Array<{ cell: [number, number]; ring: number; angle: number }> = [];
    const radius = this.options.maxRadiusCells;
    for (let i = botCell[0] - radius; i <= botCell[0] + radius; i += 1) {
      for (let j = botCell[1] - radius; j <= botCell[1] + radius; j += 1) {
        // The bridge refuses volumes containing players, including the bot itself.
        if (!this.inZone(i, j) || (i === botCell[0] && j === botCell[1])) continue;
        const record = this.options.store.getCell(i, j);
        if (record && (record.state !== "pending" || record.attempts >= MAX_ATTEMPTS)) continue;
        const ring = Math.max(Math.abs(i - center[0]), Math.abs(j - center[1]));
        if (ring === 0) continue;
        result.push({ cell: [i, j], ring, angle: Math.atan2(j - center[1], i - center[0]) });
      }
    }
    return result.sort((a, b) => a.ring - b.ring || a.angle - b.angle).map(entry => entry.cell);
  }

  private inZone(i: number, j: number): boolean {
    const [x0, z0] = cellOrigin(i, j);
    const { zone } = this.options;
    return x0 >= zone.minX && x0 + CELL_SIZE - 1 <= zone.maxX && z0 >= zone.minZ && z0 + CELL_SIZE - 1 <= zone.maxZ;
  }

  private record(i: number, j: number, patch: Partial<CellRecord>): CellRecord {
    const previous = this.options.store.getCell(i, j)
      ?? { i, j, state: "pending" as CellState, kind: "", label: "", attempts: 0, jobId: null, updatedAt: 0 };
    const next = { ...previous, ...patch, i, j, updatedAt: this.now() };
    this.options.store.putCell(next);
    return next;
  }

  private async developCell(i: number, j: number, ring: number, kind: CellKind): Promise<StepOutcome> {
    const [x0, z0] = cellOrigin(i, j);
    let survey: CellSurvey;
    try {
      survey = await this.survey(x0, z0);
    } catch (error) {
      if (error instanceof SnapshotUnavailable) {
        this.log(`Architect snapshot unavailable (${error.code})`);
        // BOUNDS means the bridge config does not (yet) cover this zone; never mark cells permanently.
        if (error.code === "UNLOADED" || error.code === "BOUNDS") return "not-loaded";
        const record = this.record(i, j, { attempts: (this.options.store.getCell(i, j)?.attempts ?? 0) + 1 });
        return record.attempts >= MAX_ATTEMPTS ? "failed" : "retry";
      }
      throw error;
    }
    const design = designCell(survey, { i, j, ring, kind });
    if ("reason" in design) {
      if (kind !== "plaza") this.record(i, j, { state: "skipped", kind, label: design.reason });
      this.log(`Architect skipped cell (${design.reason})`);
      return "skipped";
    }
    const blocks = design.placements.map(placement => ({
      position: [placement.x - x0, placement.y - survey.minY, placement.z - z0] as [number, number, number],
      state: placement.state
    }));
    if (blocks.length > 65_536) {
      this.record(i, j, { state: "skipped", kind: design.kind, label: "too-large" });
      return "skipped";
    }
    const jobId = randomUUID();
    const planHash = createHash("sha256").update(JSON.stringify({ origin: [x0, survey.minY, z0], blocks })).digest("hex");
    this.site = {
      world: this.options.presenceWorld,
      anchor: design.viewpoint,
      bounds: {
        min: [design.viewpoint[0] - 3, design.viewpoint[1] - 4, design.viewpoint[2] - 3],
        max: [design.viewpoint[0], design.viewpoint[1] + 4, design.viewpoint[2]]
      }
    };
    this.record(i, j, { state: "building", kind: design.kind, label: design.label, jobId });
    let result: BuildResult;
    try {
      result = await this.options.bridge.applyBuild({
        schemaVersion: 2,
        requestId: randomUUID(),
        deadline: new Date(this.now() + 290_000).toISOString(),
        operation: "build.apply",
        jobId,
        planHash,
        world: this.options.world,
        origin: [x0, survey.minY, z0],
        rotation: 0,
        blocks
      }, MAX_BUILD_VOLUME);
    } catch (error) {
      // The request may or may not have reached the bridge; never retry blindly.
      this.record(i, j, { state: "partial" });
      throw error;
    } finally {
      this.site = undefined;
    }
    if (result.status === "completed") {
      this.record(i, j, { state: "built" });
      this.log(`Architect built ${design.kind}`);
      this.options.announce?.(`Ich habe ${articleFor(design.label)} ${design.label} bei ${x0 + 10} / ${z0 + 10} fertiggestellt.`);
      return "built";
    }
    if (result.worldState !== "unchanged") {
      this.record(i, j, { state: "partial" });
      this.log(`Architect build partial (${result.error.code})`);
      return "partial";
    }
    if (result.error.code === "PAUSED") {
      this.record(i, j, { state: "pending" });
      return "paused";
    }
    if (RETRYABLE.has(result.error.code)) {
      const attempts = (this.options.store.getCell(i, j)?.attempts ?? 0) + 1;
      this.record(i, j, { state: "pending", attempts });
      this.log(`Architect build deferred (${result.error.code})`);
      return attempts >= MAX_ATTEMPTS ? "failed" : "retry";
    }
    this.record(i, j, { state: kind === "plaza" ? "pending" : "failed", attempts: MAX_ATTEMPTS });
    this.log(`Architect build rejected (${result.error.code})`);
    return kind === "plaza" ? "skipped" : "failed";
  }

  applyProjectBatch(request: BuildApplyRequest) {
    return this.options.bridge.applyBuild(request, PROJECT_BATCH_MAX_VOLUME);
  }

  applySiteDetails(request:LivingBuildRequest) {
    return this.options.bridge.applyBuild(request);
  }

  /** One bulk stamp of a gigabuild tile: the server applies it in time-boxed slices (`build.stamp`, schemaVersion 4). */
  applyStamp(request: BuildStampRequest) {
    return this.options.bridge.applyBuild(request);
  }

  /** Read-only world surveys (`world.index`, `world.macro`, `world.columns`) and the Chunky pre-generation (`world.pregen`). */
  async worldQuery(request: unknown): Promise<WorldResult> {
    if (!this.options.bridge.worldQuery) throw new RedisBridgeError("INTERNAL", "The bridge cannot answer world queries");
    return this.options.bridge.worldQuery(request);
  }

  /** Display-only: mirrors the world memory onto the public live map. It never touches a block. */
  async publishAtlas(request:AtlasPublishRequest): Promise<AtlasResult> {
    if (!this.options.bridge.publishAtlas) throw new RedisBridgeError("INTERNAL", "The bridge cannot publish an atlas");
    return this.options.bridge.publishAtlas(request);
  }

  private async survey(x0: number, z0: number): Promise<CellSurvey> {
    const terrain = await this.snapshot("terrain", [x0, 20, z0], [x0 + CELL_SIZE - 1, 180, z0 + CELL_SIZE - 1], TerrainSnapshotSchema);
    const minSurface = Math.min(...terrain.columns.map(column => column.surfaceY));
    const minY = Math.max(-63, minSurface - 10);
    const volume = await this.snapshot("volume", [x0, minY, z0], [x0 + CELL_SIZE - 1, Math.min(319, minY + 39), z0 + CELL_SIZE - 1], VolumeSnapshotSchema);
    return surveyCell(x0, z0, terrain.columns, volume);
  }

  /**
   * Speaks through Paper's server-side chat (no client chat signature needed behind ViaBackwards).
   * Returns false when the bridge cannot speak yet so callers can fall back to client chat.
   */
  async say(message: string, to?: string): Promise<boolean> {
    const text = message.replace(/[^\p{L}\p{N} .,:;!?()'’"„“–-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 240);
    if (!text) return true;
    try {
      const response = await this.options.bridge.request({
        schemaVersion: 1, requestId: randomUUID(), deadline: new Date(this.now() + 4_000).toISOString(),
        operation: to ? "whisper" : "say", message: text, ...(to ? { to } : {})
      });
      return response.status !== "error" || response.error.code !== "INTERNAL";
    } catch {
      return false;
    }
  }

  async snapshot<T>(
    operation: "terrain" | "volume" | "action_claim" | "frontier" | "assist" | "inscribe" | "relocate",
    min: [number, number, number],
    max: [number, number, number],
    schema: { parse(input: unknown): T },
    action?: { material: string; lines?: string[] }
  ): Promise<T> {
    const response = await this.options.bridge.request({
      schemaVersion: 1,
      requestId: randomUUID(),
      deadline: new Date(this.now() + 5_000).toISOString(),
      operation,
      ...action,
      bounds: { world: this.options.world, min, max }
    });
    if (response.status === "error") throw new SnapshotUnavailable(response.error.code,
      response.error.code === "CLAIMS_UNKNOWN" ? claimReasons.get(response.error.message) : undefined);
    return this.options.bridge.getSnapshot(response.snapshotKey, schema);
  }
}

/** Fixed, credential-free category for status counters. */
export function bridgeErrorCategory(error: unknown): string {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  const message = cause instanceof Error ? cause.message : "";
  if (error instanceof RedisBridgeError && error.code === "TIMEOUT") return "timeout";
  if (/authentication failed/i.test(message)) return "auth";
  if (/connect timed out/i.test(message)) return "connect-timeout";
  const code = /Redis connection failed: ([A-Z]+)/.exec(message)?.[1];
  if (code) return `connect-${code.toLowerCase()}`;
  if (/NOPERM|Redis error/i.test(message)) return "acl";
  return "internal";
}

function distance(a: [number, number], b: [number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function articleFor(label: string): string {
  return label === "Marktplatz" || label === "Garten" ? "einen" : label === "Straße" ? "eine" : "ein";
}
