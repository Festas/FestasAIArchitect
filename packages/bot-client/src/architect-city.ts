/**
 * Deterministic city design for the autonomous architect. Pure functions only: they turn bridge
 * snapshots into absolute block placements. No LLM output ever reaches block coordinates.
 */

export const CELL_SIZE = 20;
export const ROAD_WIDTH = 3;
export const LOT_MIN = ROAD_WIDTH;
export const LOT_MAX = CELL_SIZE - 1;

/** Natural ground the survey treats as terrain surface. */
export const GROUND_MATERIALS = [
  "grass_block", "dirt", "coarse_dirt", "rooted_dirt", "podzol", "mycelium", "sand", "red_sand",
  "gravel", "clay", "stone", "andesite", "diorite", "granite", "tuff", "deepslate", "sandstone",
  "red_sandstone", "moss_block", "mud", "snow_block", "dirt_path"
] as const;

const TREE_WOODS = ["oak", "spruce", "birch", "jungle", "acacia", "dark_oak", "mangrove", "cherry", "pale_oak"];

/**
 * Everything the architect may overwrite or clear. Must stay identical to
 * `build.replaceable-materials` in the Survival bridge config.
 */
export const NATURAL_MATERIALS: readonly string[] = [
  ...GROUND_MATERIALS,
  "short_grass", "tall_grass", "fern", "large_fern", "dandelion", "poppy", "blue_orchid", "allium",
  "azure_bluet", "red_tulip", "orange_tulip", "white_tulip", "pink_tulip", "oxeye_daisy", "cornflower",
  "lily_of_the_valley", "sunflower", "lilac", "rose_bush", "peony", "dead_bush", "sweet_berry_bush",
  "snow", "sugar_cane", "pumpkin", "melon", "brown_mushroom", "red_mushroom", "vine", "glow_lichen",
  "moss_carpet", "pink_petals", "bush", "firefly_bush", "leaf_litter", "short_dry_grass",
  "tall_dry_grass", "wildflowers", "cactus", "azalea", "flowering_azalea", "azalea_leaves",
  "flowering_azalea_leaves", "mangrove_roots",
  ...TREE_WOODS.flatMap(wood => [`${wood}_log`, `${wood}_leaves`])
];

const NATURAL = new Set(NATURAL_MATERIALS.map(name => `minecraft:${name}`));
const GROUND = new Set(GROUND_MATERIALS.map(name => `minecraft:${name}`));
const AIR = new Set(["minecraft:air", "minecraft:cave_air", "minecraft:void_air"]);
const WATER = new Set(["minecraft:water", "minecraft:bubble_column", "minecraft:seagrass",
  "minecraft:tall_seagrass", "minecraft:kelp", "minecraft:kelp_plant", "minecraft:ice"]);

export type CellKind = "plaza" | "house" | "garden" | "road";

export interface ColumnSurvey {
  ground: number | undefined;
  water: boolean;
  artificial: boolean;
  claimAllowed: boolean;
}

export interface CellSurvey {
  originX: number;
  originZ: number;
  minY: number;
  maxY: number;
  /** Material key (e.g. minecraft:stone) at an absolute position, or undefined outside the window. */
  materialAt(x: number, y: number, z: number): string | undefined;
  column(localX: number, localZ: number): ColumnSurvey;
}

export interface TerrainColumnInput { x: number; z: number; claim: string }
export interface VolumeInput {
  bounds: { min: [number, number, number]; max: [number, number, number] };
  palette: string[];
  indices: number[];
}

export function cellOrigin(i: number, j: number): [number, number] {
  return [i * CELL_SIZE - CELL_SIZE / 2, j * CELL_SIZE - CELL_SIZE / 2];
}

export function isAirMaterial(material: string | undefined): boolean {
  return material !== undefined && AIR.has(material);
}

export function isNaturalMaterial(material: string | undefined): boolean {
  return material !== undefined && NATURAL.has(material);
}

/** Builds a column-wise survey from a terrain (claims) and a volume (materials) snapshot. */
export function surveyCell(
  originX: number,
  originZ: number,
  terrain: readonly TerrainColumnInput[],
  volume: VolumeInput
): CellSurvey {
  const [minX, minY, minZ] = volume.bounds.min;
  const [maxX, maxY, maxZ] = volume.bounds.max;
  const sizeY = maxY - minY + 1;
  const sizeZ = maxZ - minZ + 1;
  const materialAt = (x: number, y: number, z: number): string | undefined => {
    if (x < minX || x > maxX || y < minY || y > maxY || z < minZ || z > maxZ) return undefined;
    const index = ((x - minX) * sizeZ + (z - minZ)) * sizeY + (y - minY);
    const paletteIndex = volume.indices[index];
    return paletteIndex === undefined ? undefined : volume.palette[paletteIndex];
  };
  const claims = new Map<string, boolean>();
  for (const column of terrain) claims.set(`${column.x},${column.z}`, column.claim === "allowed");

  const columns = new Map<string, ColumnSurvey>();
  const column = (localX: number, localZ: number): ColumnSurvey => {
    const key = `${localX},${localZ}`;
    const cached = columns.get(key);
    if (cached) return cached;
    const x = originX + localX;
    const z = originZ + localZ;
    let result: ColumnSurvey = { ground: undefined, water: false, artificial: false, claimAllowed: claims.get(`${x},${z}`) === true };
    for (let y = maxY; y >= minY; y -= 1) {
      const material = materialAt(x, y, z);
      if (material === undefined) break;
      if (AIR.has(material)) continue;
      if (WATER.has(material)) { result = { ...result, water: true }; break; }
      if (GROUND.has(material)) { result = { ...result, ground: y }; break; }
      if (NATURAL.has(material)) continue;
      result = { ...result, artificial: true };
      break;
    }
    columns.set(key, result);
    return result;
  };
  return { originX, originZ, minY, maxY, materialAt, column };
}

export interface Placement { x: number; y: number; z: number; state: string }

export interface CellDesign {
  kind: CellKind;
  label: string;
  placements: Placement[];
  /** A safe spot just outside the cell, used only for the bot's visible presence. */
  viewpoint: [number, number, number];
}

export type DesignFailure = { reason: "claimed" | "artificial" | "water" | "steep" | "no-ground" | "window" | "empty" };

class PlacementSet {
  private readonly map = new Map<string, Placement>();
  set(x: number, y: number, z: number, state: string): void {
    this.map.set(`${x},${y},${z}`, { x, y, z, state: state.startsWith("minecraft:") ? state : `minecraft:${state}` });
  }
  has(x: number, y: number, z: number): boolean {
    return this.map.has(`${x},${y},${z}`);
  }
  values(): Placement[] {
    return [...this.map.values()];
  }
}

export function hash32(...values: number[]): number {
  let h = 0x811c9dc5;
  for (const value of values) {
    h ^= value & 0xffff;
    h = Math.imul(h, 0x01000193) >>> 0;
    h ^= (value >>> 16) & 0xffff;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function pick<T>(items: readonly T[], seed: number): T {
  return items[seed % items.length]!;
}

interface HouseStyle {
  label: string;
  foundation: string;
  foundationStairs: string;
  floor: string;
  frame: string;
  wall: string;
  roof: string;
  gable: string;
  timber: boolean;
  chimney?: string;
}

export const HOUSE_STYLES: readonly HouseStyle[] = [
  { label: "Fachwerkhaus", foundation: "cobblestone", foundationStairs: "cobblestone_stairs", floor: "spruce_planks",
    frame: "dark_oak_log", wall: "calcite", roof: "dark_oak", gable: "dark_oak_planks", timber: true },
  { label: "Steinhaus", foundation: "stone_bricks", foundationStairs: "stone_brick_stairs", floor: "oak_planks",
    frame: "spruce_log", wall: "cobblestone", roof: "spruce", gable: "spruce_planks", timber: false, chimney: "cobblestone" },
  { label: "Backsteinhaus", foundation: "stone_bricks", foundationStairs: "stone_brick_stairs", floor: "dark_oak_planks",
    frame: "stone_bricks", wall: "bricks", roof: "deepslate_tile", gable: "bricks", timber: false, chimney: "bricks" },
  { label: "Birkenhaus", foundation: "cobblestone", foundationStairs: "cobblestone_stairs", floor: "birch_planks",
    frame: "stripped_birch_log", wall: "birch_planks", roof: "spruce", gable: "birch_planks", timber: true },
  { label: "Kirschholzhaus", foundation: "stone_bricks", foundationStairs: "stone_brick_stairs", floor: "cherry_planks",
    frame: "cherry_log", wall: "white_terracotta", roof: "cherry", gable: "cherry_planks", timber: true },
  { label: "Sandsteinhaus", foundation: "smooth_sandstone", foundationStairs: "smooth_sandstone_stairs", floor: "birch_planks",
    frame: "smooth_sandstone", wall: "sandstone", roof: "smooth_sandstone", gable: "sandstone", timber: false }
];

const FLOWERS = ["poppy", "dandelion", "cornflower", "allium", "azure_bluet", "oxeye_daisy", "red_tulip", "white_tulip", "lily_of_the_valley"];
const TREE_TYPES = [
  { log: "oak_log", leaves: "oak_leaves" },
  { log: "birch_log", leaves: "birch_leaves" },
  { log: "cherry_log", leaves: "cherry_leaves" },
  { log: "spruce_log", leaves: "spruce_leaves" }
];

function axisState(block: string, axis: "x" | "y" | "z"): string {
  return /_(log|wood)$/.test(block) ? `${block}[axis=${axis}]` : block;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

interface DesignContext {
  survey: CellSurvey;
  i: number;
  j: number;
  ring: number;
  out: PlacementSet;
}

function groundAt(context: DesignContext, lx: number, lz: number): number | undefined {
  const column = context.survey.column(lx, lz);
  return column.water || column.artificial ? undefined : column.ground;
}

/** Clears natural blocks (plants, leaves, terrain) in a column range by setting air. */
function clearRange(context: DesignContext, x: number, z: number, fromY: number, toY: number): void {
  for (let y = fromY; y <= toY; y += 1) {
    if (context.out.has(x, y, z)) continue;
    const material = context.survey.materialAt(x, y, z);
    if (material !== undefined && !AIR.has(material) && NATURAL.has(material)) context.out.set(x, y, z, "air");
  }
}

function lampPost(context: DesignContext, lx: number, lz: number, base: number, post = "spruce_fence"): void {
  const x = context.survey.originX + lx;
  const z = context.survey.originZ + lz;
  context.out.set(x, base + 1, z, post);
  context.out.set(x, base + 2, z, post);
  context.out.set(x, base + 3, z, "lantern[hanging=false]");
}

function tree(context: DesignContext, lx: number, lz: number, seed: number): void {
  const ground = groundAt(context, lx, lz);
  if (ground === undefined) return;
  const type = pick(TREE_TYPES, seed);
  const x0 = context.survey.originX + lx;
  const z0 = context.survey.originZ + lz;
  const height = 4 + (seed % 2);
  for (let dy = 1; dy <= height; dy += 1) context.out.set(x0, ground + dy, z0, `${type.log}[axis=y]`);
  const leaves = `${type.leaves}[persistent=true]`;
  for (let dy = height - 1; dy <= height + 1; dy += 1) {
    const radius = dy === height + 1 ? 1 : 2;
    for (let dx = -radius; dx <= radius; dx += 1) {
      for (let dz = -radius; dz <= radius; dz += 1) {
        if (Math.abs(dx) === radius && Math.abs(dz) === radius && radius === 2) continue;
        if (dx === 0 && dz === 0 && dy <= height) continue;
        context.out.set(x0 + dx, ground + dy, z0 + dz, leaves);
      }
    }
  }
  context.out.set(x0, ground + height + 2, z0, leaves);
}

function roads(context: DesignContext, lamp: boolean): void {
  const { survey, ring } = context;
  const materials = ring <= 1
    ? ["stone_bricks", "stone_bricks", "cobblestone", "andesite", "mossy_cobblestone"]
    : ["gravel", "dirt_path", "dirt_path", "coarse_dirt", "cobblestone"];
  for (let lx = 0; lx < CELL_SIZE; lx += 1) {
    for (let lz = 0; lz < CELL_SIZE; lz += 1) {
      if (lx >= ROAD_WIDTH && lz >= ROAD_WIDTH) continue;
      const ground = groundAt(context, lx, lz);
      if (ground === undefined) continue;
      const x = survey.originX + lx;
      const z = survey.originZ + lz;
      context.out.set(x, ground, z, pick(materials, hash32(x, z, 7)));
      clearRange(context, x, z, ground + 1, ground + 3);
    }
  }
  const corner = groundAt(context, ROAD_WIDTH, ROAD_WIDTH);
  if (lamp && corner !== undefined) {
    clearRange(context, survey.originX + ROAD_WIDTH, survey.originZ + ROAD_WIDTH, corner + 1, corner + 4);
    lampPost(context, ROAD_WIDTH, ROAD_WIDTH, corner);
  }
}

function lotColumns(): Array<[number, number]> {
  const result: Array<[number, number]> = [];
  for (let lx = LOT_MIN; lx <= LOT_MAX; lx += 1) for (let lz = LOT_MIN; lz <= LOT_MAX; lz += 1) result.push([lx, lz]);
  return result;
}

function house(context: DesignContext, seed: number): string | DesignFailure {
  const { survey, out } = context;
  const style = pick(HOUSE_STYLES, seed >>> 3);
  const w = pick([7, 9, 11], seed >>> 7);
  const d = pick([7, 7, 9], seed >>> 11);
  const wallH = pick([4, 5], seed >>> 13);
  const hx0 = LOT_MIN + Math.floor((LOT_MAX - LOT_MIN + 1 - w) / 2);
  const hz0 = LOT_MIN + 3;
  const footprint: Array<[number, number]> = [];
  for (let lx = hx0 - 1; lx <= hx0 + w; lx += 1) for (let lz = hz0 - 1; lz <= hz0 + d; lz += 1) footprint.push([lx, lz]);
  const grounds: number[] = [];
  for (const [lx, lz] of footprint) {
    const column = survey.column(lx, lz);
    if (column.water) return { reason: "water" };
    if (column.ground === undefined) return { reason: "no-ground" };
    grounds.push(column.ground);
  }
  if (Math.max(...grounds) - Math.min(...grounds) > 4) return { reason: "steep" };
  const F = median(grounds);
  const top = F + wallH;
  const roofLayers = Math.ceil((d + 2) / 2);
  const roofTop = top + roofLayers + 1;
  if (Math.min(...grounds) < survey.minY + 1 || roofTop + 2 > survey.maxY) return { reason: "window" };
  const X = (lx: number) => survey.originX + hx0 + lx;
  const Z = (lz: number) => survey.originZ + hz0 + lz;
  const mid = Math.floor(w / 2);
  const mz = Math.floor(d / 2);

  for (let lx = -1; lx <= w; lx += 1) {
    for (let lz = -1; lz <= d; lz += 1) {
      const ground = survey.column(hx0 + lx, hz0 + lz).ground!;
      const inside = lx >= 0 && lx < w && lz >= 0 && lz < d;
      if (inside) for (let y = ground + 1; y < F; y += 1) out.set(X(lx), y, Z(lz), style.foundation);
      clearRange(context, X(lx), Z(lz), inside ? F + 1 : Math.max(F + 1, ground + 1), roofTop + 2);
      if (!inside && ground > F) clearRange(context, X(lx), Z(lz), F + 1, ground);
    }
  }
  for (let lx = 0; lx < w; lx += 1) {
    for (let lz = 0; lz < d; lz += 1) {
      const edge = lx === 0 || lx === w - 1 || lz === 0 || lz === d - 1;
      out.set(X(lx), F, Z(lz), edge ? style.foundation : style.floor);
    }
  }
  const isWindow = (lx: number, lz: number, y: number): boolean => {
    if (y !== F + 2 && !(wallH >= 5 && y === F + 3)) return false;
    if (lz === 0 || lz === d - 1) return lx >= 1 && lx <= w - 2 && Math.abs(lx - mid) >= 2 && lx % 2 === mid % 2;
    return lz >= 1 && lz <= d - 2 && lz % 2 === mz % 2;
  };
  for (let y = F + 1; y <= top; y += 1) {
    for (let lx = 0; lx < w; lx += 1) {
      for (let lz = 0; lz < d; lz += 1) {
        const onX = lz === 0 || lz === d - 1;
        const onZ = lx === 0 || lx === w - 1;
        if (!onX && !onZ) continue;
        if (onX && onZ) { out.set(X(lx), y, Z(lz), axisState(style.frame, "y")); continue; }
        if (lz === 0 && lx === mid && y <= F + 2) continue;
        if (isWindow(lx, lz, y)) {
          out.set(X(lx), y, Z(lz), onX ? "glass_pane[east=true,west=true]" : "glass_pane[north=true,south=true]");
          continue;
        }
        if (style.timber && y === top) { out.set(X(lx), y, Z(lz), axisState(style.frame, onX ? "x" : "z")); continue; }
        if (style.timber && onX && lx % 4 === 0) { out.set(X(lx), y, Z(lz), axisState(style.frame, "y")); continue; }
        out.set(X(lx), y, Z(lz), style.wall);
      }
    }
  }
  out.set(X(mid), F + 1, Z(0), "oak_door[facing=south,half=lower,hinge=left,open=false,powered=false]");
  out.set(X(mid), F + 2, Z(0), "oak_door[facing=south,half=upper,hinge=left,open=false,powered=false]");

  const roofY = (lz: number): number => top + 1 + Math.min(lz + 1, d - lz);
  for (let k = 0; ; k += 1) {
    const zf = -1 + k;
    const zb = d - k;
    const y = top + 1 + k;
    if (zf > zb) break;
    for (let lx = -1; lx <= w; lx += 1) {
      if (zf === zb) out.set(X(lx), y, Z(zf), `${style.roof}_slab[type=bottom]`);
      else {
        out.set(X(lx), y, Z(zf), `${style.roof}_stairs[facing=south,half=bottom,shape=straight]`);
        out.set(X(lx), y, Z(zb), `${style.roof}_stairs[facing=north,half=bottom,shape=straight]`);
      }
    }
    for (const lx of [0, w - 1]) for (let lz = zf + 1; lz < zb; lz += 1) out.set(X(lx), y, Z(lz), style.gable);
  }
  if (style.chimney) {
    const cx = w - 2;
    const cz = d - 2;
    for (let y = F + 1; y <= roofY(cz) + 1; y += 1) out.set(X(cx), y, Z(cz), style.chimney);
  }
  out.set(X(mid - 2), top, Z(-1), "lantern[hanging=true]");
  out.set(X(mid + 2), top, Z(-1), "lantern[hanging=true]");
  out.set(X(1), F + 1, Z(d - 2), "lantern[hanging=false]");
  out.set(X(w - 2 - (style.chimney ? 1 : 0)), F + 1, Z(d - 2), "bookshelf");

  const stepGround = survey.column(hx0 + mid, hz0 - 1).ground!;
  if (stepGround < F) {
    for (let y = stepGround + 1; y < F; y += 1) out.set(X(mid), y, Z(-1), style.foundation);
    out.set(X(mid), F, Z(-1), `${style.foundationStairs}[facing=south,half=bottom,shape=straight]`);
  } else {
    out.set(X(mid), F, Z(-1), "dirt_path");
  }
  for (let lz = LOT_MIN; lz < hz0 - 1; lz += 1) {
    const ground = groundAt(context, hx0 + mid, lz);
    if (ground === undefined) continue;
    out.set(survey.originX + hx0 + mid, ground, survey.originZ + lz, "dirt_path");
    clearRange(context, survey.originX + hx0 + mid, survey.originZ + lz, ground + 1, ground + 2);
  }
  for (let lx = LOT_MIN; lx <= LOT_MAX; lx += 1) {
    for (let lz = LOT_MIN; lz < hz0 - 1; lz += 1) {
      if (lx === hx0 + mid) continue;
      const ground = groundAt(context, lx, lz);
      const x = survey.originX + lx;
      const z = survey.originZ + lz;
      if (ground === undefined || survey.materialAt(x, ground, z) !== "minecraft:grass_block") continue;
      if (hash32(x, z, seed) % 100 < 30 && !out.has(x, ground + 1, z)) {
        out.set(x, ground + 1, z, pick(FLOWERS, hash32(z, x)));
        clearRange(context, x, z, ground + 2, ground + 3);
      }
    }
  }
  // Crowns have radius 2: keep them clear of the roof overhang and inside this cell.
  const backZ = hz0 + d + 3;
  if (backZ + 2 <= LOT_MAX) tree(context, hx0 + (seed % 2 === 0 ? 1 : w - 2), backZ, seed);
  return style.label;
}

function flowerBed(context: DesignContext, lx: number, lz: number, floorY: number, seed: number): void {
  for (let dx = 0; dx < 2; dx += 1) {
    for (let dz = 0; dz < 2; dz += 1) {
      const x = context.survey.originX + lx + dx;
      const z = context.survey.originZ + lz + dz;
      context.out.set(x, floorY, z, "grass_block");
      context.out.set(x, floorY + 1, z, pick(FLOWERS, seed + dx * 2 + dz));
    }
  }
}

function plaza(context: DesignContext): string | DesignFailure {
  const { survey, out } = context;
  const grounds: number[] = [];
  for (const [lx, lz] of lotColumns()) {
    const column = survey.column(lx, lz);
    if (column.water) return { reason: "water" };
    if (column.ground === undefined) return { reason: "no-ground" };
    grounds.push(column.ground);
  }
  if (Math.max(...grounds) - Math.min(...grounds) > 4) return { reason: "steep" };
  const F = median(grounds);
  if (Math.min(...grounds) < survey.minY + 1 || F + 9 > survey.maxY) return { reason: "window" };
  const c = Math.floor((LOT_MIN + LOT_MAX) / 2);
  for (const [lx, lz] of lotColumns()) {
    const x = survey.originX + lx;
    const z = survey.originZ + lz;
    const ground = survey.column(lx, lz).ground!;
    for (let y = ground + 1; y < F; y += 1) out.set(x, y, z, "cobblestone");
    clearRange(context, x, z, F + 1, Math.max(F + 8, ground));
    const r = Math.max(Math.abs(lx - c), Math.abs(lz - c));
    out.set(x, F, z, r <= 1 ? "chiseled_stone_bricks" : r % 2 === 0 ? "stone_bricks" : "polished_andesite");
  }
  const X = (lx: number) => survey.originX + lx;
  const Z = (lz: number) => survey.originZ + lz;
  for (let y = F + 1; y <= F + 3; y += 1) out.set(X(c), y, Z(c), "stone_brick_wall");
  out.set(X(c), F + 4, Z(c), "lantern[hanging=false]");
  for (const [dx, dz, facing] of [[0, -1, "north"], [0, 1, "south"], [-1, 0, "west"], [1, 0, "east"]] as const) {
    out.set(X(c + dx), F + 1, Z(c + dz), `stone_brick_stairs[facing=${facing},half=bottom,shape=straight]`);
  }
  for (const offset of [-1, 0, 1]) {
    out.set(X(c + offset), F + 1, Z(c - 5), "spruce_stairs[facing=north,half=bottom,shape=straight]");
    out.set(X(c + offset), F + 1, Z(c + 5), "spruce_stairs[facing=south,half=bottom,shape=straight]");
    out.set(X(c - 5), F + 1, Z(c + offset), "spruce_stairs[facing=west,half=bottom,shape=straight]");
    out.set(X(c + 5), F + 1, Z(c + offset), "spruce_stairs[facing=east,half=bottom,shape=straight]");
  }
  for (const [lx, lz] of [[c - 4, c - 4], [c + 3, c - 4], [c - 4, c + 3], [c + 3, c + 3]] as const) {
    flowerBed(context, lx, lz, F, hash32(lx, lz));
  }
  for (const [lx, lz] of [[LOT_MIN + 1, LOT_MIN + 1], [LOT_MAX - 1, LOT_MIN + 1], [LOT_MIN + 1, LOT_MAX - 1], [LOT_MAX - 1, LOT_MAX - 1]] as const) {
    lampPost(context, lx, lz, F);
  }
  return "Marktplatz";
}

function garden(context: DesignContext, seed: number): string | DesignFailure {
  const { survey, out } = context;
  const grounds: number[] = [];
  for (const [lx, lz] of lotColumns()) {
    const column = survey.column(lx, lz);
    if (column.water) return { reason: "water" };
    if (column.ground === undefined) return { reason: "no-ground" };
    grounds.push(column.ground);
  }
  if (Math.max(...grounds) - Math.min(...grounds) > 8) return { reason: "steep" };
  if (Math.max(...grounds) + 9 > survey.maxY) return { reason: "window" };
  const c = Math.floor((LOT_MIN + LOT_MAX) / 2);
  for (const [lx, lz] of lotColumns()) {
    const x = survey.originX + lx;
    const z = survey.originZ + lz;
    const ground = survey.column(lx, lz).ground!;
    clearRange(context, x, z, ground + 1, ground + 8);
    if (lx === c || lz === c) out.set(x, ground, z, "gravel");
    else if (hash32(x, z, seed) % 100 < 22 && survey.materialAt(x, ground, z) === "minecraft:grass_block") {
      out.set(x, ground + 1, z, pick(FLOWERS, hash32(x, z)));
    }
  }
  for (const [lx, lz] of [[c - 4, c - 4], [c + 4, c - 4], [c - 4, c + 4], [c + 4, c + 4]] as const) {
    tree(context, lx, lz, seed + lx * 3 + lz);
  }
  const g = survey.column(c - 1, c - 1).ground!;
  lampPost(context, c - 1, c - 1, g);
  const benchGround = survey.column(c + 2, c - 1).ground!;
  out.set(survey.originX + c + 2, benchGround + 1, survey.originZ + c - 1, "oak_stairs[facing=north,half=bottom,shape=straight]");
  out.set(survey.originX + c + 3, benchGround + 1, survey.originZ + c - 1, "oak_stairs[facing=north,half=bottom,shape=straight]");
  return "Garten";
}

export interface DesignRequest { i: number; j: number; ring: number; kind: CellKind }

/** Designs one city cell. Returns either a full design or the reason the site is unusable. */
export function designCell(survey: CellSurvey, request: DesignRequest): CellDesign | DesignFailure {
  for (let lx = 0; lx < CELL_SIZE; lx += 1) {
    for (let lz = 0; lz < CELL_SIZE; lz += 1) {
      const column = survey.column(lx, lz);
      if (!column.claimAllowed) return { reason: "claimed" };
      if (column.artificial) return { reason: "artificial" };
    }
  }
  const seed = hash32(request.i, request.j, 0x5eed);
  const attempts: CellKind[] = request.kind === "plaza" ? ["plaza"]
    : request.kind === "house" ? ["house", "garden", "road"]
      : request.kind === "garden" ? ["garden", "road"] : ["road"];
  let lastFailure: DesignFailure = { reason: "empty" };
  for (const kind of attempts) {
    const out = new PlacementSet();
    const context: DesignContext = { survey, i: request.i, j: request.j, ring: request.ring, out };
    const label = kind === "plaza" ? plaza(context)
      : kind === "house" ? house(context, seed)
        : kind === "garden" ? garden(context, seed) : "Straße";
    if (typeof label !== "string") { lastFailure = label; continue; }
    roads(context, kind !== "plaza");
    const placements = filterPlacements(survey, out.values());
    if (placements === undefined) { lastFailure = { reason: "window" }; continue; }
    if (placements.length === 0) { lastFailure = { reason: "empty" }; continue; }
    const g = survey.column(0, 0).ground ?? survey.minY + 1;
    return { kind, label, placements, viewpoint: [survey.originX - 2, g + 1, survey.originZ - 2] };
  }
  return lastFailure;
}

/**
 * Mirrors the bridge's replacement rules: targets must currently be air, natural or identical.
 * Returns undefined if any target is outside the surveyed window or would overwrite a non-natural block.
 */
export function filterPlacements(survey: CellSurvey, placements: Placement[]): Placement[] | undefined {
  const result: Placement[] = [];
  for (const placement of placements) {
    const current = survey.materialAt(placement.x, placement.y, placement.z);
    if (current === undefined) return undefined;
    const targetMaterial = placement.state.replace(/\[.*$/, "");
    if (AIR.has(current) && targetMaterial === "minecraft:air") continue;
    if (!AIR.has(current) && !NATURAL.has(current)) return undefined;
    result.push(placement);
  }
  return result.sort((a, b) => {
    const airA = a.state === "minecraft:air" ? 0 : 1;
    const airB = b.state === "minecraft:air" ? 0 : 1;
    return airA - airB || a.y - b.y || a.x - b.x || a.z - b.z;
  });
}

/** Materials the generators may place; the Survival `build.allowed-materials` must contain all of them. */
export const ARCHITECT_PLACED_MATERIALS: readonly string[] = (() => {
  const set = new Set<string>([
    "stone_bricks", "cobblestone", "andesite", "mossy_cobblestone", "gravel", "dirt_path", "coarse_dirt",
    "spruce_fence", "lantern", "glass_pane", "oak_door", "bookshelf", "cobblestone_stairs", "stone_brick_stairs",
    "smooth_sandstone_stairs", "chiseled_stone_bricks", "polished_andesite", "stone_brick_wall", "spruce_stairs",
    "oak_stairs", "grass_block", ...FLOWERS
  ]);
  for (const style of HOUSE_STYLES) {
    for (const block of [style.foundation, style.floor, style.frame, style.wall, style.gable, `${style.roof}_stairs`, `${style.roof}_slab`]) set.add(block);
    if (style.chimney) set.add(style.chimney);
  }
  for (const type of TREE_TYPES) { set.add(type.log); set.add(type.leaves); }
  return [...set].sort();
})();
