import {
  compileWindow, planColumn, type Bounds, type MasterPlan, type Op, type PlanRaster, type Heightfield
} from "@festas/masterplan";
import type { Position } from "@festas/shared";
import { NATURAL_TERRAIN, WET_CONSTRUCTION } from "../project-batch.js";
import { findStance, sameState, type WorldReader } from "./read.js";
import { TILE, type Tiles } from "./types.js";

const bare = (s: string) => s.replace(/^minecraft:/, "").replace(/\[.*$/, "");

/** Tile grid over the graded raster; tiles without any planned column are marked skipped. */
export function makeTiles(raster: PlanRaster, size = TILE): Tiles {
  const { minX, minZ, maxX, maxZ } = raster.bounds;
  const cols = Math.ceil((maxX - minX + 1) / size), rows = Math.ceil((maxZ - minZ + 1) / size);
  const state: string[] = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    let used = false;
    for (let z = minZ + r * size; z < Math.min(maxZ + 1, minZ + (r + 1) * size) && !used; z++) {
      for (let x = minX + c * size; x < Math.min(maxX + 1, minX + (c + 1) * size); x++) {
        if (raster.ownerAt(x, z) >= 0 || raster.surfaceAt(x, z) !== "natural" || raster.targetAt(x, z) !== undefined) { used = true; break; }
      }
    }
    state.push(used ? "." : "s");
  }
  return { minX, minZ, cols, rows, state: state.join(""), order: [], size };
}

export function tileRect(t: Tiles, index: number): Bounds {
  const c = index % t.cols, r = Math.floor(index / t.cols);
  return { minX: t.minX + c * t.size, minZ: t.minZ + r * t.size, maxX: t.minX + (c + 1) * t.size - 1, maxZ: t.minZ + (r + 1) * t.size - 1 };
}

export const tileCenter = (t: Tiles, index: number): [number, number] => {
  const b = tileRect(t, index);
  return [(b.minX + b.maxX + 1) / 2, (b.minZ + b.maxZ + 1) / 2];
};

export function setTile(t: Tiles, index: number, mark: "." | "d" | "p" | "s"): Tiles {
  return { ...t, state: t.state.slice(0, index) + mark + t.state.slice(index + 1) };
}

export function tally(t: Tiles) {
  let todo = 0, done = 0, partial = 0, skipped = 0;
  for (const ch of t.state) {
    if (ch === ".") todo++; else if (ch === "d") done++; else if (ch === "p") partial++; else skipped++;
  }
  return { todo, done, partial, skipped, total: t.state.length };
}

/**
 * Next tile to build: the core of the plan first, then outwards, preferring tiles near the bot so it does not
 * zig-zag across the site. Ties break on index, so the order is deterministic.
 */
export function pickTile(t: Tiles, bot: [number, number], center: [number, number]): number | undefined {
  let best: number | undefined, bestScore = Infinity;
  for (let i = 0; i < t.state.length; i++) {
    if (t.state[i] !== ".") continue;
    const [cx, cz] = tileCenter(t, i);
    const score = Math.hypot(cx - center[0], cz - center[1]) + 0.55 * Math.hypot(cx - bot[0], cz - bot[1]);
    if (score < bestScore) { bestScore = score; best = i; }
  }
  return best;
}

/** Whether the bridge may write `state` over the block that is there now (mirrors the in-game placement rules). */
export function writable(live: string, state: string): boolean {
  const name = bare(live);
  if (/^(air|cave_air|void_air)$/.test(name) || NATURAL_TERRAIN.has(name)) return true;
  return name === "water" && WET_CONSTRUCTION.has(bare(state));
}

export type PackageOutcome =
  | { kind: "ready"; blocks: { position: Position; state: string }[]; stances: Position[]; origin: Position; skipped: number; wet: number; artificial: number }
  | { kind: "empty" }
  | { kind: "unloaded"; columns: number };

const LAYER_ORDER: Record<string, number> = { terraform: 0, fabric: 1, structure: 2, detail: 3 };

/**
 * Everything needed to bring one rectangle of the plan into the world, derived from the blocks the bot sees now:
 * clearing, cutting and filling to the graded raster, then fabric, structures and details. Operations the world
 * already satisfies are dropped, so a package is safe to rebuild after a restart.
 * With `tolerateUnloaded` (stamps compiled from the surveyed terrain) columns outside the reader are skipped instead of
 * voiding the whole package.
 */
export function buildPackage(input: { plan: MasterPlan; raster: PlanRaster; hf: Heightfield; rect: Bounds; reader: WorldReader; tolerateUnloaded?: boolean }): PackageOutcome {
  const { plan, raster, hf, rect, reader } = input;
  const writer = compileWindow(plan, raster, hf, rect);
  const compiled = writer.ops();
  const columnTop = new Map<number, number>();
  const key = (x: number, z: number) => (x - rect.minX) * 4096 + (z - rect.minZ);
  for (const op of compiled) {
    if (op.state === "minecraft:air") continue;
    const k = key(op.x, op.z);
    if (op.y > (columnTop.get(k) ?? -1e9)) columnTop.set(k, op.y);
  }
  const merged = new Map<string, Op>();
  const put = (op: Op) => merged.set(`${op.x},${op.y},${op.z}`, op);
  let unloaded = 0, wet = 0, artificial = 0;
  const groundOf = new Map<number, number>();
  for (let z = rect.minZ; z <= rect.maxZ; z++) for (let x = rect.minX; x <= rect.maxX; x++) {
    const target = raster.targetAt(x, z);
    if (target === undefined) continue;
    const owner = raster.ownerAt(x, z), surface = raster.surfaceAt(x, z);
    const planned = owner >= 0 || surface !== "natural";
    const clearTo = Math.max(columnTop.get(key(x, z)) ?? target, target + (planned ? 3 : 2));
    const column = planColumn(reader, x, z, target, undefined, clearTo);
    if (column.outcome === "unloaded") { unloaded++; continue; }
    if (column.outcome === "wet") { wet++; continue; }
    if (column.outcome === "artificial") { artificial++; continue; }
    groundOf.set(key(x, z), column.ground!);
    for (const op of column.ops) put(op);
  }
  if (unloaded > 0 && !input.tolerateUnloaded) return { kind: "unloaded", columns: unloaded };
  for (const op of compiled) put(op);
  const ops = [...merged.values()].sort((a, b) =>
    LAYER_ORDER[a.layer]! - LAYER_ORDER[b.layer]! ||
    (a.state === "minecraft:air" ? (b.state === "minecraft:air" ? b.y - a.y : -1) : (b.state === "minecraft:air" ? 1 : a.y - b.y)) ||
    a.x - b.x || a.z - b.z);
  const blocks: { position: Position; state: string }[] = [];
  let skipped = 0;
  for (const op of ops) {
    const live = reader.block(op.x, op.y, op.z);
    if (live === undefined) { skipped++; continue; }
    if (op.state === "minecraft:air") {
      if (/^minecraft:(air|cave_air|void_air)$/.test(live)) continue;
    } else if (sameState(reader.exact(op.x, op.y, op.z), op.state)) continue;
    if (!writable(live, op.state)) { skipped++; continue; }
    blocks.push({ position: [op.x, op.y, op.z], state: op.state });
  }
  if (!blocks.length) return { kind: "empty" };
  const cx = Math.round((rect.minX + rect.maxX) / 2), cz = Math.round((rect.minZ + rect.maxZ) / 2);
  const stances = pickStances(reader, raster, hf, rect, groundOf);
  const origin: Position = stances[0] ?? [cx, hf.groundAt(cx, cz) + 1, cz];
  return { kind: "ready", blocks, stances, origin, skipped, wet, artificial };
}

const SOLID_SURFACES = new Set(["building", "temple", "wall", "bridge", "dock"]);

/**
 * Standing spots inside the tile that terraforming leaves alone (flat, dry, unbuilt), nearest to the middle first.
 * The pipeline walks the bot to whichever stance reaches the most pending blocks.
 */
function pickStances(reader: WorldReader, raster: PlanRaster, hf: Heightfield, rect: Bounds, groundOf: Map<number, number>): Position[] {
  const cx = (rect.minX + rect.maxX) / 2, cz = (rect.minZ + rect.maxZ) / 2;
  const spots: { p: Position; d: number }[] = [];
  const step = 8;
  for (let z = rect.minZ + 2; z <= rect.maxZ; z += step) for (let x = rect.minX + 2; x <= rect.maxX; x += step) {
    const target = raster.targetAt(x, z);
    const natural = hf.groundAt(x, z);
    if ((target !== undefined && Math.abs(target - natural) > 1) || SOLID_SURFACES.has(raster.surfaceAt(x, z)) || hf.wetAt(x, z)) continue;
    const stance = findStance(reader, x, z, groundOf.get((x - rect.minX) * 4096 + (z - rect.minZ)) ?? natural);
    if (stance) spots.push({ p: stance, d: Math.hypot(x - cx, z - cz) });
  }
  return spots.sort((a, b) => a.d - b.d).slice(0, 40).map(s => s.p);
}

/** Split a rectangle into halves along its longer side (for packages that exceed the phase budget). */
export function splitRect(r: Bounds): [Bounds, Bounds] {
  const w = r.maxX - r.minX + 1, d = r.maxZ - r.minZ + 1;
  if (w >= d) {
    const mid = r.minX + Math.floor(w / 2);
    return [{ ...r, maxX: mid - 1 }, { ...r, minX: mid }];
  }
  const mid = r.minZ + Math.floor(d / 2);
  return [{ ...r, maxZ: mid - 1 }, { ...r, minZ: mid }];
}
