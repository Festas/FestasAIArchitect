import { randomUUID } from "node:crypto";
import { deflateSync, inflateSync } from "node:zlib";
import type { Bounds, Heightfield, MacroRegionData } from "@festas/masterplan";
import { WORLD_NO_WATER, type WorldColumnsResult, type WorldIndexResult, type WorldMacroResult, type WorldResult } from "@festas/shared";

/** One region file of the world (512x512 blocks) as the server lists it. */
export interface RegionEntry {
  rx: number;
  rz: number;
  /** Modification time of the region file in seconds; a changed value means the cached survey is stale. */
  stamp: number;
  kib: number;
}

export interface WorldIndex {
  regions: RegionEntry[];
  spawn: [number, number];
  /** Half the width of the world border, 0 when there is none. */
  border: number;
  /** Whether the server can pre-generate chunks. */
  chunky: boolean;
}

export type ColumnStep = 1 | 2 | 4 | 8;

export interface PregenReply {
  accepted: boolean;
  /** When a refused request may be repeated. */
  retryInSeconds: number;
  detail: string;
}

/**
 * The architect's eyes on the whole world, answered by the server without a bot nearby: which regions exist, a coarse
 * survey of each, exact columns of any rectangle, and the chunk pre-generation that makes new ground available.
 * Everything but `pregen` is read-only.
 */
export interface WorldSurvey {
  index(): Promise<WorldIndex>;
  macro(rx: number, rz: number): Promise<MacroRegionData>;
  /** Writes the measured columns into `hf` (every sample covers `step` x `step` columns) and counts what could not be read. */
  columns(hf: Heightfield, area: Bounds, step: ColumnStep): Promise<{ measured: number; missing: number }>;
  pregen(x: number, z: number, radius: number): Promise<PregenReply>;
}

const CELLS = 256;
const ROW = 1 + 2 + 1 + 1 + 1 + 1 + 1 + 2 + 1;

const clampInt = (v: unknown, lo: number, hi: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : 0;
};

/** A region as compact text for the key-value store: the cell arrays packed into one deflated, base64-coded buffer. */
export function packRegion(r: MacroRegionData): string {
  const buffer = Buffer.alloc(CELLS * ROW);
  let at = 0;
  const u8 = (a: ArrayLike<number>, hi = 255) => { for (let k = 0; k < CELLS; k++) buffer.writeUInt8(clampInt(a[k], 0, hi), at++); };
  u8(r.gen, 2);
  for (let k = 0; k < CELLS; k++) { buffer.writeInt16LE(clampInt(r.ground[k], -1024, 4096), at); at += 2; }
  u8(r.wet, 100); u8(r.depth); u8(r.rough); u8(r.tree, 100); u8(r.built, 100);
  for (let k = 0; k < CELLS; k++) { buffer.writeUInt16LE(clampInt(r.biome[k], 0, 65_535), at); at += 2; }
  u8(r.claim, 2);
  return JSON.stringify({ v: 1, rx: r.rx, rz: r.rz, s: r.stamp, p: r.palette, d: deflateSync(buffer, { level: 6 }).toString("base64") });
}

/** The inverse of packRegion; undefined for anything that is not a well-formed region. */
export function unpackRegion(text: string): MacroRegionData | undefined {
  try {
    const o = JSON.parse(text) as { v?: number; rx?: number; rz?: number; s?: number; p?: unknown; d?: unknown };
    if (o.v !== 1 || !Number.isInteger(o.rx) || !Number.isInteger(o.rz) || typeof o.d !== "string" || !Array.isArray(o.p)) return undefined;
    const buffer = inflateSync(Buffer.from(o.d, "base64"));
    if (buffer.length !== CELLS * ROW) return undefined;
    let at = 0;
    const u8 = () => { const a = new Uint8Array(CELLS); for (let k = 0; k < CELLS; k++) a[k] = buffer.readUInt8(at++); return a; };
    const gen = u8();
    const ground = new Int16Array(CELLS); for (let k = 0; k < CELLS; k++) { ground[k] = buffer.readInt16LE(at); at += 2; }
    const wet = u8(), depth = u8(), rough = u8(), tree = u8(), built = u8();
    const biome = new Uint16Array(CELLS); for (let k = 0; k < CELLS; k++) { biome[k] = buffer.readUInt16LE(at); at += 2; }
    const claim = u8();
    return { rx: o.rx!, rz: o.rz!, stamp: Number(o.s) || 0, palette: o.p.map(String), gen, ground, wet, depth, rough, tree, built, biome, claim };
  } catch { return undefined; }
}

export interface KeyValue {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
}

/** Surveyed regions kept between runs: a region is reused as long as its file has not changed since. */
export class RegionCache {
  constructor(private readonly store: KeyValue, private readonly prefix: string) {}
  private key(rx: number, rz: number) { return `${this.prefix}${rx},${rz}`; }
  get(rx: number, rz: number, stamp: number): MacroRegionData | undefined {
    const text = this.store.get(this.key(rx, rz));
    if (!text) return undefined;
    const region = unpackRegion(text);
    return region && region.rx === rx && region.rz === rz && region.stamp === stamp ? region : undefined;
  }
  put(region: MacroRegionData) { this.store.set(this.key(region.rx, region.rz), packRegion(region)); }
}

// ---- the survey over the bridge --------------------------------------------------------------------------------------

type WorldOperation = "world.index" | "world.macro" | "world.columns" | "world.pregen";
type Reply<Op extends WorldOperation> = Extract<WorldResult, { status: "ok"; operation: Op }>;

/** A world.* request the server answered with an error or that could not be delivered. */
export class WorldQueryError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = "WorldQueryError"; }
}

export interface BridgeSurveyOptions {
  /** The bridge's world name (the plugin refuses any other). */
  world: string;
  /** Sends one validated world.* request and returns the validated reply (RedisBridgeClient.worldQuery). */
  query: (request: unknown) => Promise<WorldResult>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Shortest gap between two requests; the bridge allows 90 requests a minute for everything, stamps included. */
  gapMs?: number;
}

/**
 * Largest block span per axis of one world.columns request. The server caps a request at 16 384 columns and 256 chunks:
 * 128 x 128 samples at step 1, 16 chunks per axis (240 blocks, a multiple of every step) at the coarser steps.
 */
const COLUMN_WINDOW: Record<ColumnStep, number> = { 1: 128, 2: 240, 4: 240, 8: 240 };
const REPLY_WAIT_MS = 12_000;
const LIMIT_BACKOFF_MS = [4_000, 9_000];
/** How long a refused pre-generation should wait before the next try, by error code. */
const PREGEN_RETRY_S: Record<string, number> = { LIMIT: 130, PAUSED: 120, TIMEOUT: 60, UNLOADED: 900, BOUNDS: 3_600, INTERNAL: 600 };

/**
 * WorldSurvey over the Redis bridge: one request per window, paced below the bridge's request limit, repeated after a
 * LIMIT reply, and written into the heightfield the planner reads.
 */
export function bridgeSurvey(options: BridgeSurveyOptions): WorldSurvey {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const gap = options.gapMs ?? 1_100;
  let last = Number.NEGATIVE_INFINITY;
  // Requests of concurrent callers queue up here, so the gap holds between any two of them.
  let turn: Promise<void> = Promise.resolve();

  const paced = (): Promise<void> => {
    const mine = turn.then(async () => {
      const wait = last + gap - now();
      if (wait > 0) await sleep(wait);
      last = now();
    });
    turn = mine.catch(() => undefined);
    return mine;
  };

  async function ask<Op extends WorldOperation>(operation: Op, body: Record<string, unknown>): Promise<Reply<Op>> {
    for (let attempt = 0; ; attempt++) {
      await paced();
      let reply: WorldResult;
      try {
        reply = await options.query({ schemaVersion: 1, requestId: randomUUID(), deadline: new Date(now() + REPLY_WAIT_MS).toISOString(), world: options.world, operation, ...body });
      } catch (error) {
        throw new WorldQueryError((error as { code?: string }).code ?? "INTERNAL", error instanceof Error ? error.message.slice(0, 160) : "world request failed");
      }
      if (reply.status === "ok") {
        if (reply.operation !== operation) throw new WorldQueryError("INTERNAL", `${operation} was answered with ${reply.operation}`);
        return reply as Reply<Op>;
      }
      const backoff = LIMIT_BACKOFF_MS[attempt];
      if (reply.error.code === "LIMIT" && backoff !== undefined) { await sleep(backoff); continue; }
      throw new WorldQueryError(reply.error.code, `${operation}: ${reply.error.message}`);
    }
  }

  async function window(hf: Heightfield, x0: number, z0: number, x1: number, z1: number, step: ColumnStep): Promise<{ measured: number; missing: number }> {
    let r: WorldColumnsResult;
    try { r = await ask("world.columns", { minX: x0, minZ: z0, maxX: x1, maxZ: z1, step }); } catch (error) {
      // Outside the world border nothing exists, which is a missing sample and not a failure of the survey.
      if (error instanceof WorldQueryError && error.code === "BOUNDS") {
        const n = (Math.floor((x1 - x0) / step) + 1) * (Math.floor((z1 - z0) / step) + 1);
        return { measured: 0, missing: n };
      }
      throw error;
    }
    if (r.minX !== x0 || r.minZ !== z0 || r.step !== step) throw new WorldQueryError("INTERNAL", "world.columns answered another window");
    let measured = 0, missing = 0;
    for (let j = 0; j < r.depth; j++) {
      for (let i = 0; i < r.width; i++) {
        const k = j * r.width + i;
        if (r.known[k] !== 1) { missing++; continue; }
        measured++;
        const water = r.water[k] === WORLD_NO_WATER ? undefined : r.water[k];
        const biome = r.palette[r.biome[k]!] ?? "minecraft:plains";
        const bx = r.minX + i * step, bz = r.minZ + j * step;
        for (let dz = 0; dz < step; dz++) for (let dx = 0; dx < step; dx++) hf.set(bx + dx, bz + dz, r.ground[k]!, water, biome, r.canopy[k]!);
      }
    }
    return { measured, missing };
  }

  return {
    async index() {
      const r: WorldIndexResult = await ask("world.index", {});
      // Region files of a probed world carry no time; an hourly stamp makes a cached survey expire instead of living forever.
      const probe = r.source === "probe" ? Math.floor(now() / 3_600_000) : undefined;
      return {
        regions: r.regions.map(([rx, rz, stamp, kib]) => ({ rx, rz, stamp: probe ?? stamp, kib })),
        spawn: [r.spawn[0], r.spawn[1]],
        border: r.border,
        chunky: r.chunky
      };
    },

    async macro(rx, rz) {
      const r: WorldMacroResult = await ask("world.macro", { rx, rz });
      // The caller knows the region file's time; the stamp is set there.
      return { rx, rz, stamp: 0, palette: r.palette, gen: r.gen, ground: r.ground, wet: r.wet, depth: r.depth, rough: r.rough, tree: r.tree, built: r.built, biome: r.biome, claim: r.claim };
    },

    async columns(hf, area, step) {
      const minX = Math.max(Math.floor(area.minX), hf.minX), minZ = Math.max(Math.floor(area.minZ), hf.minZ);
      const maxX = Math.min(Math.ceil(area.maxX), hf.maxX), maxZ = Math.min(Math.ceil(area.maxZ), hf.maxZ);
      const side = COLUMN_WINDOW[step];
      let measured = 0, missing = 0;
      for (let z = minZ; z <= maxZ; z += side) {
        for (let x = minX; x <= maxX; x += side) {
          const got = await window(hf, x, z, Math.min(maxX, x + side - 1), Math.min(maxZ, z + side - 1), step);
          measured += got.measured; missing += got.missing;
        }
      }
      return { measured, missing };
    },

    async pregen(x, z, radius): Promise<PregenReply> {
      const r = Math.min(2_048, Math.max(64, Math.round(radius)));
      try {
        await ask("world.pregen", { x: Math.round(x), z: Math.round(z), radius: r });
        return { accepted: true, retryInSeconds: 0, detail: "Der Auftrag läuft im Hintergrund." };
      } catch (error) {
        const code = error instanceof WorldQueryError ? error.code : "INTERNAL";
        return { accepted: false, retryInSeconds: PREGEN_RETRY_S[code] ?? 600, detail: error instanceof Error ? error.message.slice(0, 120) : code };
      }
    }
  };
}
