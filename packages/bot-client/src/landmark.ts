import { randomUUID } from "node:crypto";
import type { Bot } from "mineflayer";
import { z } from "zod";
import {
  compileDesign, DesignScriptSchema, encodeGround, generateCastle, generateCathedral, generateGarden, generateHouse, generateStreet,
  GARDEN_PLANTS, GardenRecipeSchema, HouseRecipeSchema, STREET_CELL,
  type CastlePlan, type CastleRecipe, type DesignScript, type CathedralRecipe, type GardenRecipe, type HouseRecipe, type StreetRecipe
} from "@festas/city-planner";
import { baseBlock, blockStateSchema, positionSchema, type PhysicalProject, type Position } from "@festas/shared";
import { weather } from "@festas/voxel-forge";
import type { ConstructHeader } from "@festas/world-brain";
import { CELL_SIZE, cellOrigin } from "./architect-city.js";
import type { ArchitectCellRow } from "./database.js";
import { NATURAL_TERRAIN, sameBlock } from "./project-batch.js";
import { forgeDesign, type ForgeRecipe } from "./forge-site.js";

/** A landmark occupies a 3x3 block of settlement cells. */
export const LANDMARK_CELLS = 3;
export const LANDMARK_SPAN = LANDMARK_CELLS * CELL_SIZE;
const MAX_SITE_BLOCKS = 11_000;
const MAX_STEP = 10;
const SITE_PHASE = 3_800;

const GROUND = new Set([
  "grass_block", "dirt", "coarse_dirt", "rooted_dirt", "podzol", "mycelium", "sand", "red_sand", "gravel", "clay",
  "stone", "andesite", "diorite", "granite", "tuff", "deepslate", "moss_block", "snow_block", "dirt_path",
  "sandstone", "red_sandstone", "mud"
]);
const LIQUID = new Set(["water", "lava", "bubble_column", "kelp", "kelp_plant", "seagrass", "tall_seagrass"]);
const EMPTY = new Set(["air", "cave_air", "void_air"]);
const CLEAR = /(_log|_leaves|tall_grass|large_fern|sunflower|lilac|rose_bush|peony|^snow|azalea|sugar_cane|cactus|pumpkin|melon|mushroom|vine)$/;

export interface LandmarkState {
  id: string;
  name: string;
  lore: string;
  /** Absent on castles queued before houses used this pipeline. */
  kind?: "castle" | "cathedral" | "garden" | "house" | "street" | "demolish" | "design" | "forge" | "giga";
  /** Demolition carries only its stances; its air blocks live in the site phases. */
  recipe: CastleRecipe | CathedralRecipe | GardenRecipe | HouseRecipe | StreetRecipe | DemolishRecipe | GigaRecipe | DesignScript | ForgeRecipe;
  /** Settlement purpose of a house (residence, workshop, civic ...). */
  purpose?: string;
  /** Size of the parcel in settlement cells (3 for castles, 1 for houses). */
  cells?: number;
  rotation: CastlePlan["rotation"];
  i0: number; j0: number;
  origin: Position;
  /** Platform phases are stored compactly under separate keys (see encodeSite). */
  siteChunks: number;
  phase: number;
  phases: number;
  started: number;
  removing?: string;
  ruin?: boolean;
}

export interface DemolishRecipe { stances: Position[] }
/** One package of a gigabuild: its blocks live in the site phases, like a demolition's. */
export interface GigaRecipe { stances: Position[]; project: string; tile: number }

/** Read only the replay fields from pre-archive phase records; never trust their old phase or completion data. */
const legacyPlot = z.object({
  id:z.uuid(), cells:z.literal(1), i0:z.int(), j0:z.int(), origin:positionSchema, rotation:z.literal([0,90,180,270]),
  purpose:z.string().min(1).max(128).optional(), started:z.int().nonnegative()
});
export const LegacyPlotSchema = z.discriminatedUnion("kind",[
  legacyPlot.extend({kind:z.literal("house"),recipe:HouseRecipeSchema}),
  legacyPlot.extend({kind:z.literal("design"),recipe:DesignScriptSchema.extend({footprint:z.literal("plot")})})
]);

/** 3x3 parcels next to (but not on) the settlement, closest to its centre first. */
export function landmarkSites(cells: ArchitectCellRow[], bad: ReadonlySet<string>): [number, number][] {
  const taken = new Set(cells.map(c => `${c.i},${c.j}`));
  const built = cells.filter(c => c.state === "built");
  if (!built.length) return [];
  const ci = built.reduce((s, c) => s + c.i, 0) / built.length, cj = built.reduce((s, c) => s + c.j, 0) / built.length;
  const near = (i0: number, j0: number) => cells.some(c =>
    Math.max(Math.max(i0 - c.i, c.i - (i0 + 2), 0), Math.max(j0 - c.j, c.j - (j0 + 2), 0)) <= 2);
  const sites: [number, number][] = [];
  const lo = (v: number[]) => Math.min(...v) - 5, hi = (v: number[]) => Math.max(...v) + 3;
  for (let i0 = lo(cells.map(c => c.i)); i0 <= hi(cells.map(c => c.i)); i0++) {
    for (let j0 = lo(cells.map(c => c.j)); j0 <= hi(cells.map(c => c.j)); j0++) {
      if (bad.has(`${i0},${j0}`) || !near(i0, j0)) continue;
      let free = true;
      for (let a = 0; a < LANDMARK_CELLS && free; a++) for (let b = 0; b < LANDMARK_CELLS; b++) {
        if (taken.has(`${i0 + a},${j0 + b}`)) { free = false; break; }
      }
      if (free) sites.push([i0, j0]);
    }
  }
  return sites.sort(([a, b], [c, d]) => Math.hypot(a + 1 - ci, b + 1 - cj) - Math.hypot(c + 1 - ci, d + 1 - cj));
}

/** Rotate the gate (generated facing south) toward the settlement centre. */
export function rotationToward(i0: number, j0: number, cells: ArchitectCellRow[], span = LANDMARK_CELLS): CastlePlan["rotation"] {
  const built = cells.filter(c => c.state === "built");
  const ci = built.reduce((s, c) => s + c.i, 0) / Math.max(1, built.length);
  const cj = built.reduce((s, c) => s + c.j, 0) / Math.max(1, built.length);
  const mid = (span - 1) / 2;
  const dx = ci - (i0 + mid), dz = cj - (j0 + mid);
  if (Math.abs(dz) >= Math.abs(dx)) return dz >= 0 ? 0 : 180;
  return dx > 0 ? 270 : 90;
}

export function parcelOrigin(i0: number, j0: number, plan: Pick<CastlePlan, "width" | "depth">): [number, number] {
  const [x0, z0] = cellOrigin(i0, j0);
  return [x0 + Math.floor((LANDMARK_SPAN - plan.width) / 2), z0 + Math.floor((LANDMARK_SPAN - plan.depth) / 2)];
}

/**
 * Read the parcel from the client's loaded chunks and plan a level platform: fill hollows with dirt and grass,
 * cut knolls and trees down to the median ground. Any player block or water in the footprint rejects the parcel.
 */
export interface Apron {
  /** Width of the blended slope around the plot. */
  width: number;
  /** Columns that must stay untouched (streets, neighbouring buildings, foreign claims). */
  keep: (x: number, z: number) => boolean;
}

const MEADOW_PLANTS = ["short_grass", "short_grass", "short_grass", "fern", "dandelion", "poppy", "oxeye_daisy", "azure_bluet", "cornflower"];
const noise = (x: number, z: number, salt: number) => {
  let h = Math.imul(x, 374_761_393) ^ Math.imul(z, 668_265_263) ^ Math.imul(salt, 2_147_483_647);
  h = Math.imul(h ^ (h >>> 13), 1_274_126_177);
  return ((h ^ (h >>> 16)) >>> 0) / 4_294_967_296;
};

export function surveyParcel(bot: Bot, plan: Pick<CastlePlan, "width" | "depth">, ox: number, oz: number, tolerateSigns = false,
  apron?: Apron):
  { y: number; blocks: { position: Position; state: string }[] } | "unloaded" | "artificial" | "water" | "steep" | "costly" {
  const feet = bot.entity.position;
  const at = (x: number, y: number, z: number) => bot.blockAt(feet.offset(x - feet.x, y - feet.y, z - feet.z));
  const top = Math.floor(feet.y) + 48, bottom = Math.floor(feet.y) - 48;
  const columns: { x: number; z: number; ground: number; soft: Position[] }[] = [];
  for (let x = ox; x < ox + plan.width; x++) for (let z = oz; z < oz + plan.depth; z++) {
    const soft: Position[] = [];
    let ground: number | undefined;
    for (let y = top; y >= bottom; y--) {
      const block = at(x, y, z);
      if (!block) return "unloaded";
      const name = block.name;
      if (EMPTY.has(name) || tolerateSigns && name.endsWith("_sign")) continue;
      if (LIQUID.has(name)) return "water";
      if (GROUND.has(name)) { ground = y; break; }
      if (!NATURAL_TERRAIN.has(name) && !CLEAR.test(name)) return "artificial";
      soft.push([x, y, z]);
    }
    if (ground === undefined) return "unloaded";
    columns.push({ x, z, ground, soft });
  }
  const heights = columns.map(c => c.ground).sort((a, b) => a - b);
  const y = heights[Math.floor(heights.length / 2)];
  if (heights[Math.floor(heights.length * 0.05)] < y - MAX_STEP || heights[Math.floor(heights.length * 0.95)] > y + MAX_STEP) return "steep";
  const blocks: { position: Position; state: string }[] = [];
  const planned = new Set<string>();
  for (const c of columns) {
    if (c.ground < y) {
      for (let h = Math.max(c.ground + 1, y - MAX_STEP); h < y; h++) blocks.push({ position: [c.x, h, c.z], state: "minecraft:dirt" });
      blocks.push({ position: [c.x, y, c.z], state: "minecraft:grass_block[snowy=false]" });
    } else if (c.ground > y) {
      for (let h = y + 1; h <= Math.min(c.ground, y + MAX_STEP + 6); h++) {
        blocks.push({ position: [c.x, h, c.z], state: "minecraft:air" });
        planned.add(String([c.x, h, c.z]));
      }
    }
    for (const position of c.soft) {
      const name = at(...position)!.name;
      // Ground-level flowers and grass stay as meadow; trees, tall plants and anything above the platform go.
      if (position[1] > y && (CLEAR.test(name) || position[1] > y + 1) && !planned.has(String(position))) {
        blocks.push({ position, state: "minecraft:air" });
      }
    }
  }
  if (apron) blocks.push(...blend(at, plan, ox, oz, y, top, bottom, apron));
  if (blocks.length > MAX_SITE_BLOCKS) return "costly";
  return { y, blocks };
}

/**
 * Organic terraforming: instead of a cliff at the plot edge, the ground eases from the platform back to the
 * natural terrain along a noisy smoothstep slope. Trees, water, player builds and kept columns are left alone,
 * and fresh slopes get a sprinkle of meadow plants so they read as grown rather than cut.
 */
function blend(at: (x: number, y: number, z: number) => { name: string } | null, plan: Pick<CastlePlan, "width" | "depth">,
  ox: number, oz: number, y: number, top: number, bottom: number, apron: Apron) {
  const placed = new Map<string, { position: Position; state: string }>();
  const out = { push: (block: { position: Position; state: string }) => placed.set(String(block.position), block) };
  const w = apron.width;
  for (let x = ox - w; x < ox + plan.width + w; x++) for (let z = oz - w; z < oz + plan.depth + w; z++) {
    const d = Math.max(ox - x, x - (ox + plan.width - 1), oz - z, z - (oz + plan.depth - 1));
    if (d <= 0 || apron.keep(x, z)) continue;
    let ground: number | undefined;
    let wooded = false;
    for (let h = top; h >= bottom; h--) {
      const name = at(x, h, z)?.name;
      if (name === undefined) break;
      if (EMPTY.has(name) || MEADOW_PLANTS.includes(name)) continue;
      if (/_log$|_leaves$/.test(name)) { wooded = true; break; }
      if (GROUND.has(name)) ground = h;
      break;
    }
    if (ground === undefined || wooded || Math.abs(ground - y) > MAX_STEP) continue;
    const t = Math.min(1, (d + (noise(x, z, 1) - 0.5) * 0.9) / (w + 1));
    const f = t <= 0 ? 0 : t * t * (3 - 2 * t);
    const target = Math.round(y + (ground - y) * f);
    if (target === ground) continue;
    if (target < ground) {
      for (let h = target + 1; h <= ground + 1; h++) {
        const name = at(x, h, z)?.name;
        if (name && !EMPTY.has(name)) out.push({ position: [x, h, z], state: "minecraft:air" });
      }
    } else {
      for (let h = ground + 1; h < target; h++) out.push({ position: [x, h, z], state: "minecraft:dirt" });
      const above = at(x, target + 1, z)?.name;
      if (above && !EMPTY.has(above)) out.push({ position: [x, target + 1, z], state: "minecraft:air" });
    }
    out.push({ position: [x, target, z], state: "minecraft:grass_block[snowy=false]" });
    const sprout = noise(x, z, 2);
    if (sprout < 0.22) {
      out.push({ position: [x, target + 1, z], state: "minecraft:" + MEADOW_PLANTS[Math.floor(noise(x, z, 3) * MEADOW_PLANTS.length)] });
    }
  }
  return [...placed.values()].sort((a, b) => a.position[1] - b.position[1]);
}

type SiteBlock = { position: Position; state: string };
const SITE_CODES: Record<string, string> = { a: "minecraft:air", d: "minecraft:dirt", g: "minecraft:grass_block[snowy=false]",
  s: "minecraft:short_grass", f: "minecraft:fern", y: "minecraft:dandelion", r: "minecraft:poppy", o: "minecraft:oxeye_daisy",
  b: "minecraft:azure_bluet", c: "minecraft:cornflower" };

/** Platform blocks as compact origin-relative phases ("dx.dy.dz" + a|d|g), each well below the 64 KiB meta limit. */
export function encodeSite(site: SiteBlock[], origin: Position): string[] {
  const code = Object.fromEntries(Object.entries(SITE_CODES).map(([k, v]) => [v, k]));
  const chunks: string[] = [];
  for (let i = 0; i < site.length; i += SITE_PHASE) {
    const slice = site.slice(i,i+SITE_PHASE);
    if (slice.some(b => !code[b.state])) {
      // A ruin can retain many oriented materials. Never encode an unknown state as an air target.
      const palette = [...new Set(slice.map(b => b.state))];
      const indices = new Map(palette.map((state,index) => [state,index]));
      const rows = slice.map(({position:[x,y,z],state}) => [x-origin[0],y-origin[1],z-origin[2],indices.get(state)]);
      const encoded = JSON.stringify([palette,rows]);
      if (encoded.length > 65_536) {
        const mid = Math.floor(slice.length/2);
        if (!mid) throw new Error("Site material exceeds storage limit");
        chunks.push(...encodeSite(slice.slice(0,mid),origin),...encodeSite(slice.slice(mid),origin));
      } else chunks.push(encoded);
    } else {
      chunks.push(slice.map(({ position: [x, y, z], state }) =>
        `${x - origin[0]}.${y - origin[1]}.${z - origin[2]}${code[state]}`).join(","));
    }
  }
  return chunks;
}

export function decodeSite(chunk: string, origin: Position): SiteBlock[] {
  if (chunk.startsWith("[")) {
    const [materials,rows]:[string[],number[][]] = JSON.parse(chunk);
    const palette = materials.map(state => blockStateSchema.parse(state));
    return rows.map(([x,y,z,n]) => {
      if (!Number.isInteger(n) || !palette[n]) throw new Error("Invalid site palette index");
      const position = positionSchema.parse([x+origin[0],y+origin[1],z+origin[2]]);
      return {position,state:palette[n]};
    });
  }
  return chunk ? chunk.split(",").map(entry => {
    const [x, y, z] = entry.slice(0, -1).split(".").map(Number);
    const state = SITE_CODES[entry.slice(-1)];
    if (!state || ![x,y,z].every(Number.isSafeInteger)) throw new Error("Invalid site phase");
    return { position: [origin[0] + x, origin[1] + y, origin[2] + z] as Position, state };
  }) : [];
}

/** The deterministic plan of a landmark or expert house; the only place recipes become blocks. */
type DesignBlock = { position: Position; state: string };
export interface DesignPlan {
  blocks: DesignBlock[]; phases: { name?: string; blocks: DesignBlock[] }[]; stances: Position[]; gate: Position;
  sign: { target: Position; feet: Position }; width: number; depth: number; height: number; variant?: string;
}

export function designOf(state: Pick<LandmarkState, "kind" | "recipe" | "rotation" | "purpose">): DesignPlan {
  if (state.kind === "forge") return forgeDesign(state.recipe as ForgeRecipe);
  if (state.kind === "street") return generateStreet(state.recipe as StreetRecipe);
  if (state.kind === "demolish" || state.kind === "giga") {
    const stances = (state.recipe as DemolishRecipe | GigaRecipe).stances;
    return { blocks: [], phases: [], stances, gate: stances[0], sign: { target: stances[0], feet: stances[0] }, width: 1, depth: 1, height: 1 };
  }
  if (state.kind === "design") return compileDesign(state.recipe as DesignScript, state.rotation);
  if (state.kind === "cathedral") return generateCathedral(state.recipe as CathedralRecipe, state.rotation, { stainedGlass: true });
  if (state.kind === "garden") return generateGarden(state.recipe as GardenRecipe, state.rotation);
  return state.kind === "house"
    ? generateHouse(state.recipe as HouseRecipe, state.rotation, state.purpose)
    : generateCastle(state.recipe as CastleRecipe, state.rotation);
}

export function streetState(recipe: StreetRecipe, i: number, j: number, origin: Position, siteChunks: number, now = Date.now()): LandmarkState {
  const plan = generateStreet(recipe);
  return { id: randomUUID(), kind: "street", cells: 1, purpose: recipe.kind, name: recipe.name, lore: plan.variant,
    recipe, rotation: 0, i0: i, j0: j, origin, siteChunks, phase: 0, phases: siteChunks + plan.phases.length, started: now };
}

/** Weather only the load-bearing fabric. New growth must occupy a cell in the original mask. */
export function weatheredFabric(mask:SiteBlock[], level:number, seed:number) {
  const masonry = mask.filter(b => b.position[1] >= level &&
    /(stone|bricks|planks|sandstone|_log|_wood|_pillar|_terracotta|_concrete|calcite|andesite|tuff)$/.test(baseBlock(b.state)));
  if (!masonry.some(b => b.position[1] === level) || !masonry.some(b => b.position[1] > level+2)) return;
  const height = Math.max(...masonry.map(b => b.position[1]))-level+1;
  const remains = weather({
    schemaVersion:1,id:"heritage",kind:"ruin",dimensions:{x:CELL_SIZE,y:height,z:CELL_SIZE},
    blocks:masonry.map(({position:[x,y,z],state}) => ({position:[x,y-level,z],state}))
  },seed,.5);
  const footprint = new Set(mask.map(b => String(b.position)));
  const retained = new Map<string,string>();
  for (const {position:[x,y,z],state} of remains.blocks) {
    const k = `${x},${level+y},${z}`;
    if (footprint.has(k)) retained.set(k,state);
  }
  return retained.size >= 24 && retained.size < mask.length ? retained : undefined;
}

/** Tear down a building cell top-down through site phases; stances are given in world coordinates. */
export function demolishState(blocks: Position[], level: number, stances: Position[], i: number, j: number, origin: Position,
  name: string, now = Date.now(), retained?:ReadonlyMap<string,string>): { state: LandmarkState; site: string[] } {
  // Above the surrounding ground: air; at ground level: meadow again; below: dirt, so no pits remain.
  const sorted = [...blocks].sort((a, b) => Number(b[1]>level)-Number(a[1]>level) || (a[1]>level ? b[1]-a[1] : a[1]-b[1]));
  const site = encodeSite(sorted.map(position => ({ position, state: retained?.get(String(position)) ??
    (position[1] > level ? "minecraft:air" : position[1] === level ? "minecraft:grass_block[snowy=false]" : "minecraft:dirt") })), origin);
  return { site, state: { id: randomUUID(), kind: "demolish", cells: 1, purpose: "demolition", name, lore: "Abriss",
    ...(retained ? {ruin:true} : {}),
    recipe: { stances: stances.map(([x, y, z]) => [x - origin[0], y - origin[1], z - origin[2]] as Position) },
    rotation: 0, i0: i, j0: j, origin, siteChunks: site.length, phase: 0, phases: site.length, started: now } };
}

const VEGETATION = /(short_grass|tall_grass|fern|dandelion|poppy|orchid|allium|bluet|tulip|daisy|cornflower|lily_of_the_valley|dead_bush|^snow|moss_carpet|pink_petals|bush|leaf_litter|dry_grass|wildflowers)$/;

/**
 * Terrain of a street cell from the client's chunks: ground height per column relative to the median, water,
 * and columns to keep untouched (trees, player blocks, claims). Vegetation above used columns is cleared later.
 */
export function surveyStreet(bot: Bot, ox: number, oz: number, allowed: (x: number, z: number) => boolean):
  { y: number; ground: string; vegetation: Map<string, Position[]> } | "unloaded" | "blocked" {
  const feet = bot.entity.position;
  const at = (x: number, y: number, z: number) => bot.blockAt(feet.offset(x - feet.x, y - feet.y, z - feet.z));
  const top = Math.floor(feet.y) + 40, bottom = Math.floor(feet.y) - 40;
  const columns = new Map<string, number | "water" | "keep">();
  const vegetation = new Map<string, Position[]>();
  for (let x = 0; x < STREET_CELL; x++) for (let z = 0; z < STREET_CELL; z++) {
    const wx = ox + x, wz = oz + z;
    let result: number | "water" | "keep" = "keep";
    for (let y = top; y >= bottom; y--) {
      const block = at(wx, y, wz);
      if (!block) return "unloaded";
      const name = block.name;
      if (EMPTY.has(name) || name.endsWith("_leaves") || VEGETATION.test(name)) continue;
      if (LIQUID.has(name)) { result = "water"; break; }
      if (GROUND.has(name)) { result = y; break; }
      break;
    }
    if (typeof result === "number") {
      const plants: Position[] = [];
      for (let y = result + 1; y <= result + 3; y++) {
        const name = at(wx, y, wz)!.name;
        if (VEGETATION.test(name)) plants.push([wx, y, wz]);
        else if (!EMPTY.has(name)) { result = "keep"; break; }
      }
      if (typeof result === "number") vegetation.set(`${x},${z}`, plants);
    }
    columns.set(`${x},${z}`, allowed(wx, wz) ? result : "keep");
  }
  const heights = [...columns.values()].filter((h): h is number => typeof h === "number").sort((a, b) => a - b);
  if (heights.length < STREET_CELL * STREET_CELL * 0.4) return "blocked";
  const y = heights[Math.floor(heights.length / 2)];
  const ground = encodeGround((x, z) => { const h = columns.get(`${x},${z}`)!; return typeof h === "number" ? h - y : h; });
  return { y, ground, vegetation };
}

/** Grand works on a 3x3 parcel: a castle, a cathedral or a garden. */
export type GrandKind = "castle" | "cathedral" | "garden" | "design";
export type GrandRecipe = CastleRecipe | CathedralRecipe | GardenRecipe | DesignScript;

export interface GrandEntry {
  name: string; kind?: GrandKind; recipe: GrandRecipe;
  id?: string; rotation?: LandmarkState["rotation"];
}

/** Older history had no IDs or rotations. Require one unique fit to the actual archived fabric. */
export function replayGarden(site: ConstructHeader, mask: PhysicalProject["blocks"], history: GrandEntry[]) {
  if (site.kind !== "garden" || site.disposition !== "partial" || !mask.length || !z.uuid().safeParse(site.id).success) return;
  const observed = new Map(mask.map(b => [String(b.position), baseBlock(b.state)]));
  let match: { state: LandmarkState; targets: PhysicalProject["blocks"] } | undefined;
  for (const entry of history) {
    if (entry.kind !== "garden" || entry.id !== undefined && entry.id !== site.id) continue;
    const parsed = GardenRecipeSchema.safeParse(entry.recipe);
    if (!parsed.success || parsed.data.name !== entry.name) continue;
    for (const rotation of [0,90,180,270] as const) {
      if (entry.rotation !== undefined && rotation !== entry.rotation) continue;
      const plan = generateGarden(parsed.data,rotation);
      const [ox,oz] = parcelOrigin(site.i,site.j,plan);
      const state: LandmarkState = {
        id:site.id,kind:"garden",recipe:plan.recipe,rotation,name:plan.recipe.name,lore:plan.recipe.lore,
        i0:site.i,j0:site.j,origin:[ox,site.baseY,oz],cells:LANDMARK_CELLS,started:site.builtAt,
        siteChunks:0,phase:plan.phases.length-1,phases:plan.phases.length
      };
      const targets = landmarkBlocks(state,plan);
      let found = 0;
      const fits = targets.every(b => {
        const actual = observed.get(String(b.position)), name = baseBlock(b.state);
        // Organic soil equivalents satisfy a site but are not recorded as the architect's exact blocks.
        if (!actual) return name === "grass_block" || name === "dirt" || GARDEN_PLANTS.has(name);
        found++;
        return actual === name;
      });
      if (!fits || found !== mask.length) continue;
      if (match) return;
      match = { state, targets };
    }
  }
  return match;
}

export function landmarkState(recipe: GrandRecipe, rotation: CastlePlan["rotation"], i0: number, j0: number,
  origin: Position, siteChunks: number, now = Date.now(), kind: GrandKind = "castle"): LandmarkState {
  const plan = designOf({ kind, recipe, rotation });
  return { id: randomUUID(), kind, cells: LANDMARK_CELLS, name: recipe.name, lore: (recipe as { lore?: string }).lore ?? recipe.name,
    recipe: "recipe" in plan ? plan.recipe as GrandRecipe : recipe, rotation, i0, j0, origin, siteChunks, phase: 0, phases: siteChunks + plan.phases.length, started: now };
}

/** A design of the bot's own studio, on one plot (cells 1) or a 3x3 grand parcel. */
export function designState(script: DesignScript, purpose: string, rotation: CastlePlan["rotation"], i0: number, j0: number,
  origin: Position, siteChunks: number, cells: 1 | 3, now = Date.now()): LandmarkState {
  const plan = compileDesign(script, rotation);
  return { id: randomUUID(), kind: "design", cells, purpose, name: script.name, lore: (script as { lore?: string }).lore ?? plan.variant,
    recipe: script, rotation, i0, j0, origin, siteChunks, phase: 0, phases: siteChunks + plan.phases.length, started: now };
}

export function houseState(recipe: HouseRecipe, purpose: string, rotation: CastlePlan["rotation"], i: number, j: number,
  origin: Position, siteChunks: number, now = Date.now()): LandmarkState {
  const plan = generateHouse(recipe, rotation, purpose);
  return { id: randomUUID(), kind: "house", cells: 1, purpose, name: plan.recipe.name, lore: plan.variant,
    recipe: plan.recipe, rotation, i0: i, j0: j, origin, siteChunks, phase: 0, phases: siteChunks + plan.phases.length, started: now };
}

/** The physical job for the landmark's current phase, in world coordinates; platform phases pass their blocks. */
export function landmarkJob(state: LandmarkState, mode: PhysicalProject["mode"], town: string,
  site: SiteBlock[] = []): PhysicalProject {
  const plan = designOf(state);
  const [ox, oy, oz] = state.origin;
  const world = (p: Position): Position => [ox + p[0], oy + p[1], oz + p[2]];
  const blocks = state.phase < state.siteChunks
    ? site
    : plan.phases[state.phase - state.siteChunks].blocks.map(b => ({ position: world(b.position), state: b.state }));
  const stances = plan.stances.length ? plan.stances : [plan.gate];
  return {
    version: 1, id: randomUUID(), mode, schematic: `${state.kind ?? "castle"}-${state.id}`,
    purpose: state.kind === "house" || state.kind === "forge" || (state.kind === "design" && state.cells === 1) ? (state.purpose ?? "residence").slice(0, 128)
      : state.kind === "street" ? (state.purpose === "plaza" || state.purpose === "park" ? state.purpose : "street")
      : state.kind === "demolish" ? "demolition" : "landmark",
    town: town.slice(0, 60), i: state.i0 + Math.floor((state.cells ?? LANDMARK_CELLS) / 2),
    j: state.j0 + Math.floor((state.cells ?? LANDMARK_CELLS) / 2), origin: state.origin,
    landmark: { id: state.id, name: state.name.slice(0, 48), phase: state.phase, phases: state.phases },
    blocks, roads: stances.slice(0, 100).map(world)
  };
}

/** Lore sign beside the approach, in world coordinates. */
export function landmarkSign(state: LandmarkState) {
  const plan = designOf(state);
  const [ox, oy, oz] = state.origin;
  const world = (p: Position): Position => [ox + p[0], oy + p[1], oz + p[2]];
  return { target: world(plan.sign.target), feet: world(plan.sign.feet) };
}

/** Design blocks of the finished castle in world coordinates. */
export function landmarkBlocks(state: Pick<LandmarkState, "kind" | "recipe" | "rotation" | "origin" | "purpose">,
  plan = designOf(state)) {
  const [ox, oy, oz] = state.origin;
  return plan.blocks
    .map(b => ({ position: [ox + b.position[0], oy + b.position[1], oz + b.position[2]] as Position, state: b.state }));
}

export function inspectLandmark(bot: Bot, design: PhysicalProject["blocks"], strictClear = false) {
  const p = bot.entity.position;
  const missing: PhysicalProject["blocks"] = [];
  let unknown = 0;
  for (const block of design) {
    const [x,y,z] = block.position;
    const actual = bot.blockAt(p.offset(x-p.x,y-p.y,z-p.z));
    if (!actual) unknown++;
    else if (!sameBlock(actual.name, block.state,strictClear)) missing.push(block);
  }
  return { missing, unknown };
}
