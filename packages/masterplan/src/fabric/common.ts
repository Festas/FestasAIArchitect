import type { Bounds } from "../geo.js";
import { FAMILIES, ROOFS, type Fam, type StyleKit } from "../materials.js";
import { clamp, fbm, smoothstep } from "../noise.js";
import { FACINGS, FACING_STEP, lantern, type Facing } from "../prims.js";
import type { SurfaceKind } from "../raster.js";
import { Rng, hash, seedOf } from "../rng.js";
import type { VoxelWriter } from "../writer.js";
import type { CompileCtx } from "../ctx.js";

export const mc = (name: string) => `minecraft:${name}`;
/** Fresh deterministic stream for integer coordinates: independent of how often anything else drew numbers. */
export const rngAt = (seed: number, ...v: number[]) => new Rng(Math.floor(hash(seed, ...v) * 4_294_967_296));
export const seedFor = (planSeed: number, id: string) => (planSeed ^ seedOf(id)) >>> 0;

export const PAVED = new Set<SurfaceKind>(["avenue", "street", "lane", "trail", "plaza", "court", "temple", "stairs", "bridge", "path", "dock"]);
export const ROAD_SURFACES = new Set<SurfaceKind>(["avenue", "street", "lane", "trail"]);
export const GREEN_SURFACES = new Set<SurfaceKind>(["lawn", "park", "garden", "orchard", "pasture", "field", "yard"]);
/** Columns on which furniture (lamps, trees, stalls) may stand. */
export const FREE_SURFACES = new Set<SurfaceKind>(["natural", "yard", "lawn", "park", "garden", "path", "plaza", "court", "orchard", "pasture"]);
export const PLANTABLE = new Set(["grass_block", "dirt", "coarse_dirt", "podzol", "moss_block", "rooted_dirt", "farmland"]);

export const FLOWERS = ["poppy", "dandelion", "cornflower", "oxeye_daisy", "azure_bluet", "allium", "blue_orchid", "red_tulip", "orange_tulip", "pink_tulip", "white_tulip", "lily_of_the_valley"] as const;
export const TALL_PLANTS = new Set(["tall_grass", "large_fern"]);

const nameOf = (state: string) => state.slice(state.indexOf(":") + 1).split("[")[0]!;
export { nameOf };

/** Smooth noise remapped so that thresholds behave like uniform quantiles (value noise clusters around 0.5). */
export const uni = (n: number) => smoothstep(0.2, 0.8, n);
/** Uniform-ish unit value mixing broad patches and per-block grain, for `mixAt`. */
export function texU(seed: number, x: number, z: number, patch = 6, grain = 0.4): number {
  const u = uni(fbm(seed, x, z, patch * 2, 2)) * (1 - grain) + hash(seed ^ 0x55, x, z) * grain;
  return clamp(0.5 + (u - 0.5) * 1.3, 0, 0.9999);
}

const WEAR: Record<string, [string, string]> = {
  stone_bricks: ["mossy_stone_bricks", "cracked_stone_bricks"], cobblestone: ["mossy_cobblestone", "gravel"], polished_andesite: ["andesite", "stone_bricks"],
  smooth_sandstone: ["sandstone", "sand"], sandstone: ["cut_sandstone", "sand"], cut_sandstone: ["sandstone", "sand"], deepslate_tiles: ["cobbled_deepslate", "deepslate_bricks"],
  polished_deepslate: ["deepslate_tiles", "cobbled_deepslate"], polished_blackstone: ["blackstone", "polished_blackstone_bricks"], bricks: ["stone_bricks", "cobblestone"],
  mud_bricks: ["packed_mud", "coarse_dirt"], packed_mud: ["coarse_dirt", "mud_bricks"], polished_diorite: ["polished_andesite", "diorite"], smooth_quartz: ["polished_diorite", "quartz_bricks"],
  smooth_stone: ["stone", "cobblestone"], prismarine_bricks: ["prismarine", "stone_bricks"], gravel: ["coarse_dirt", "dirt_path"], dirt_path: ["coarse_dirt", "gravel"],
  coarse_dirt: ["dirt_path", "gravel"], bamboo_planks: ["dirt_path", "gravel"], quartz_bricks: ["polished_diorite", "smooth_quartz"], blackstone: ["cobbled_deepslate", "polished_blackstone"],
  mossy_stone_bricks: ["stone_bricks", "cracked_stone_bricks"], mossy_cobblestone: ["cobblestone", "moss_block"], cobbled_deepslate: ["deepslate_tiles", "gravel"]
};
/** Weathered variant of a paving block: moss, cracks or dirt creeping in. */
export function wear(block: string, u: number): string {
  const w = WEAR[block];
  return w ? (u < 0.5 ? w[0] : w[1]) : block;
}

const familyByFull = new Map<string, Fam>();
for (const f of [...Object.values(FAMILIES), ...Object.values(ROOFS)]) if (!familyByFull.has(f.full)) familyByFull.set(f.full, f);
/** Family (stairs/slab/wall) of a full block, falling back to the kit's base masonry. */
export const familyOf = (full: string, kit: StyleKit): Fam => familyByFull.get(full) ?? kit.base;

export const stairState = (name: string, rise: Facing, half: "bottom" | "top" = "bottom") => `minecraft:${name}[facing=${rise},half=${half},shape=straight,waterlogged=false]`;
export const slabState = (name: string, type: "bottom" | "top" | "double" = "bottom") => `minecraft:${name}[type=${type},waterlogged=false]`;
export const logState = (name: string, axis: "x" | "y" | "z" = "y") => `minecraft:${name}[axis=${axis}]`;
export const hay = (axis: "x" | "y" | "z" = "y") => `minecraft:hay_block[axis=${axis}]`;
export const ladderState = (facing: Facing) => `minecraft:ladder[facing=${facing},waterlogged=false]`;
export const gateState = (name: string, facing: Facing, open = false) => `minecraft:${name}[facing=${facing},in_wall=false,open=${open},powered=false]`;
export const leafState = (species: string, distance = 1) => `minecraft:${species}_leaves[distance=${Math.min(7, Math.max(1, distance))},persistent=true,waterlogged=false]`;
export const carvedPumpkin = (facing: Facing) => `minecraft:carved_pumpkin[facing=${facing}]`;
export const vineState = (face: Facing | "up") => `minecraft:vine[east=${face === "east"},north=${face === "north"},south=${face === "south"},up=${face === "up"},west=${face === "west"}]`;
export const petals = (facing: Facing, amount: number) => `minecraft:pink_petals[facing=${facing},flower_amount=${amount}]`;
export const rotationFacing = (turns: number): Facing => FACINGS[((turns % 4) + 4) % 4]!;

/** Facing of the unit step closest to a vector. */
export function facingToward(dx: number, dz: number): Facing {
  return Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? "east" : "west") : (dz > 0 ? "south" : "north");
}
export const stepOf = (f: Facing) => FACING_STEP[f];

/** Plant or flower on the block at y-1; tall plants get both halves. */
export function plant(w: VoxelWriter, x: number, y: number, z: number, name: string, keep = true) {
  if (TALL_PLANTS.has(name)) {
    w.set(x, y, z, `minecraft:${name}[half=lower]`, keep);
    w.set(x, y + 1, z, `minecraft:${name}[half=upper]`, keep);
  } else w.set(x, y, z, `minecraft:${name}`, keep);
}

/** The block written (or placed earlier in this window) under a plant must accept it. */
export function plantableBelow(w: VoxelWriter, x: number, y: number, z: number): boolean {
  const s = w.get(x, y, z);
  return s !== undefined && PLANTABLE.has(nameOf(s));
}

export function lampBlock(kit: StyleKit, hanging = false) { return lantern(kit.lamp, hanging); }

/** Post with a lantern on top: fence or wall column of `h` blocks. */
export function lampPost(w: VoxelWriter, x: number, y: number, z: number, kit: StyleKit, h = 3, style = 0) {
  const post = style % 2 === 0 && kit.base.wall ? kit.base.wall : kit.timber.fence;
  for (let i = 1; i <= h; i++) w.set(x, y + i, z, mc(post));
  w.set(x, y + h + 1, z, lampBlock(kit));
}

export function overlapsWindow(w: VoxelWriter, b: Bounds, margin = 0) {
  return b.minX - margin <= w.window.maxX && b.maxX + margin >= w.window.minX && b.minZ - margin <= w.window.maxZ && b.maxZ + margin >= w.window.minZ;
}

/** Intersection of an area with the writer window as inclusive integer ranges, or undefined when disjoint. */
export function clipToWindow(w: VoxelWriter, b: Bounds, margin = 0): { x0: number; x1: number; z0: number; z1: number } | undefined {
  const x0 = Math.max(w.window.minX, Math.floor(b.minX - margin)), x1 = Math.min(w.window.maxX, Math.ceil(b.maxX + margin));
  const z0 = Math.max(w.window.minZ, Math.floor(b.minZ - margin)), z1 = Math.min(w.window.maxZ, Math.ceil(b.maxZ + margin));
  return x0 > x1 || z0 > z1 ? undefined : { x0, x1, z0, z1 };
}

const elementIndex = new WeakMap<object, Map<object, number>>();
/** Index of an element in plan.elements (the raster stores owners as indices). */
export function indexOfElement(ctx: CompileCtx, el: object): number {
  let map = elementIndex.get(ctx.plan.elements);
  if (!map) { map = new Map(ctx.plan.elements.map((e, i) => [e, i])); elementIndex.set(ctx.plan.elements, map); }
  return map.get(el) ?? -1;
}

export const wet = (ctx: CompileCtx, x: number, z: number) => ctx.hf.wetAt(x, z);
/** Column where something may be built next to the fabric: not under water and not claimed by a building or wall. */
export function freeColumn(ctx: CompileCtx, x: number, z: number): boolean {
  return FREE_SURFACES.has(ctx.surface(x, z)) && !wet(ctx, x, z);
}

/** Materials the bridge may place into water, with their slab/stair/wall/fence variants. */
export const WATER_SAFE_STEMS = ["stone_bricks", "polished_andesite", "spruce_planks", "dark_oak_planks", "spruce_log", "cobblestone", "sandstone"];
const WATER_SAFE_VARIANT = /^(stone_brick|polished_andesite|spruce|dark_oak|cobblestone|sandstone)_(slab|stairs|wall|fence|fence_gate)$/;
export const isWaterSafe = (name: string) => WATER_SAFE_STEMS.includes(name) || WATER_SAFE_VARIANT.test(name);
/** A full block for a spot at or just above the water surface, swapped for stone bricks when it is not water-safe. */
export function waterSafe(ctx: CompileCtx, x: number, y: number, z: number, name: string): string {
  const wy = ctx.waterY(x, z);
  return wy !== undefined && y <= wy + 1 && !isWaterSafe(name) ? "stone_bricks" : name;
}
