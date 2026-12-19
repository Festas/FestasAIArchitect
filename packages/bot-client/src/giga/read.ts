import { setImmediate } from "node:timers/promises";
import type { Bot } from "mineflayer";
import { Heightfield, isAir, isGrowth, isWater, type WorldProbe } from "@festas/masterplan";
import type { Position } from "@festas/shared";
import { formatMineflayerBlock } from "../build-executor.js";

/** Read access to the blocks the bot's client has loaded; the only way the gigabuild engine looks at the world. */
export interface WorldReader extends WorldProbe {
  /** Block name without namespace, or undefined when the chunk is not loaded. */
  name(x: number, y: number, z: number): string | undefined;
  biome(x: number, y: number, z: number): string | undefined;
  /** Full state string with properties (slower than `block`). */
  exact(x: number, y: number, z: number): string | undefined;
}

export function botReader(bot: Bot): WorldReader {
  const at = (x: number, y: number, z: number) => {
    const p = bot.entity.position;
    // The +0.5 keeps float error from crossing a block boundary.
    return bot.blockAt(p.offset(x + 0.5 - p.x, y + 0.5 - p.y, z + 0.5 - p.z));
  };
  return {
    name: (x, y, z) => at(x, y, z)?.name,
    block: (x, y, z) => { const b = at(x, y, z); return b ? `minecraft:${b.name}` : undefined; },
    biome: (x, y, z) => { const b = at(x, y, z) as { biome?: { name?: string } } | null; return b?.biome?.name; },
    exact: (x, y, z) => {
      const b = at(x, y, z);
      if (!b) return undefined;
      return typeof b.getProperties === "function" ? formatMineflayerBlock(b) : `minecraft:${b.name}`;
    }
  };
}

export interface Column { ground: number; water?: number; canopy: number }

const air = (r: WorldReader, x: number, y: number, z: number) => isAir(`minecraft:${r.name(x, y, z) ?? "air"}`);

/**
 * Surface of one column: the top solid ground without trees, the water surface above it and the height of any
 * growth (treetops) on top. Starts near `hint` so flat areas cost a handful of block reads.
 */
export function scanColumn(r: WorldReader, x: number, z: number, hint: number, floor = -60, ceil = 316): Column | "unloaded" {
  let y = Math.max(floor, Math.min(ceil, Math.round(hint) + 3));
  if (r.name(x, y, z) === undefined) return "unloaded";
  while (y > floor && air(r, x, y, z)) y--;
  for (let guard = 0; guard < 200 && y < ceil; guard++) {
    let moved = false;
    for (let k = 1; k <= 3; k++) {
      if (!air(r, x, y + k, z)) { y += k; moved = true; break; }
    }
    if (!moved) break;
  }
  const top = y;
  let water: number | undefined;
  let canopy = 0;
  let sawGrowth = false;
  for (; y > floor; y--) {
    const name = r.name(x, y, z);
    if (name === undefined) return "unloaded";
    const state = `minecraft:${name}`;
    if (isAir(state)) continue;
    if (isWater(state) || name === "ice" || name === "frosted_ice") { if (water === undefined) water = y; continue; }
    if (isGrowth(state)) { sawGrowth = true; continue; }
    if (sawGrowth && water === undefined) canopy = Math.max(0, top - y);
    return { ground: y, water, canopy };
  }
  return "unloaded";
}

export interface ScanOptions {
  /** Sample every `step`-th column and copy it over the cell. */
  step?: number;
  /** Where the ground is roughly (starting height of the search). */
  hint?: number;
  /** Cooperative yield every this many sampled columns. */
  slice?: number;
  alive?: () => boolean;
}

/** Fill `hf` from the loaded chunks inside `area`; returns how many columns were measured and how many were unloaded. */
export async function scanArea(r: WorldReader, hf: Heightfield, area: { minX: number; minZ: number; maxX: number; maxZ: number },
  options: ScanOptions = {}) {
  const step = Math.max(1, options.step ?? 1), slice = options.slice ?? 2500;
  let hint = options.hint ?? 64;
  let measured = 0, missing = 0, sampled = 0;
  const minX = Math.max(area.minX, hf.minX), maxX = Math.min(area.maxX, hf.maxX);
  const minZ = Math.max(area.minZ, hf.minZ), maxZ = Math.min(area.maxZ, hf.maxZ);
  for (let z = minZ; z <= maxZ; z += step) {
    let rowHint = hint;
    for (let x = minX; x <= maxX; x += step) {
      const c = scanColumn(r, x, z, rowHint);
      if (c === "unloaded") { missing++; continue; }
      rowHint = c.ground;
      const biome = r.biome(x, c.ground, z) ?? "minecraft:plains";
      for (let dz = 0; dz < step && z + dz <= maxZ; dz++) for (let dx = 0; dx < step && x + dx <= maxX; dx++) {
        hf.set(x + dx, z + dz, c.ground, c.water, biome.includes(":") ? biome : `minecraft:${biome}`, Math.min(255, c.canopy));
      }
      measured++;
      if (++sampled % slice === 0) {
        await setImmediate();
        if (options.alive && !options.alive()) return { measured, missing, aborted: true };
      }
    }
    hint = rowHint;
  }
  return { measured, missing, aborted: false };
}

/** Ground cover with no collision box: a bot may stand in it and the server's stance check accepts it. */
const SOFT = /^(short_grass|tall_grass|fern|large_fern|dead_bush|dandelion|poppy|blue_orchid|allium|azure_bluet|red_tulip|orange_tulip|white_tulip|pink_tulip|oxeye_daisy|cornflower|lily_of_the_valley|sunflower|lilac|rose_bush|peony|short_dry_grass|tall_dry_grass|wildflowers|leaf_litter|pink_petals|moss_carpet)$/;
const clear = (r: WorldReader, x: number, y: number, z: number) => {
  const name = r.name(x, y, z) ?? "";
  if (air(r, x, y, z) || SOFT.test(name)) return true;
  // A single snow layer has no collision box either.
  return name === "snow" && /[[,]layers=1(]|,)/.test(r.exact(x, y, z) ?? "");
};

/**
 * A safe two-high standing spot on dry, solid, natural ground near (x, z), as feet position. Grass, flowers and ferns
 * at feet or head height are fine (they have no collision box), and so are treetops far above.
 */
export function findStance(r: WorldReader, x: number, z: number, hint: number): Position | undefined {
  const verdict = stanceVerdict(r, x, z, hint);
  return typeof verdict === "string" ? undefined : verdict;
}

/** A stance, or the reason (a short lowercase identifier) why the column offers none. */
export function stanceVerdict(r: WorldReader, x: number, z: number, hint: number): Position | string {
  const c = scanColumn(r, x, z, hint);
  if (c === "unloaded") return "unloaded";
  if (c.water !== undefined) return "water";
  const feet = c.ground + 1;
  for (const y of [feet, feet + 1]) {
    if (!clear(r, x, y, z)) return `${y === feet ? "feet" : "head"}_${(r.name(x, y, z) ?? "unknown").replace(/[^a-z_]/g, "").slice(0, 32)}`;
  }
  const ground = r.name(x, c.ground, z) ?? "";
  if (/(leaves|log|cactus|lava|magma|fire|campfire|berry|powder_snow|pointed_dripstone|ice$)/.test(ground)) return `ground_${ground.replace(/[^a-z_]/g, "").slice(0, 32)}`;
  return [x, feet, z];
}

/** Compare two block states ignoring property order and the namespace. */
export function sameState(a: string | undefined, b: string): boolean {
  if (a === undefined) return false;
  const norm = (s: string) => {
    const m = /^(?:minecraft:)?([a-z0-9_]+)(?:\[(.*)\])?$/.exec(s);
    if (!m) return s;
    const props = (m[2] ?? "").split(",").filter(Boolean).sort().join(",");
    return props ? `${m[1]}[${props}]` : m[1]!;
  };
  return norm(a) === norm(b);
}
