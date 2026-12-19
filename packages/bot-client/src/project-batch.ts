import { createHash, randomUUID } from "node:crypto";
import type { Bot } from "mineflayer";
import { GARDEN_PLANTS, GARDEN_SOILS } from "@festas/city-planner";
import { baseBlock, VolumeSnapshotSchema, type BuildApplyRequest, type PhysicalProject, type Position } from "@festas/shared";
import type { CityArchitect } from "./architect-loop.js";

type Reader = Pick<CityArchitect, "snapshot">;
type Blocks = PhysicalProject["blocks"];
export const PROJECT_BATCH_MAX_VOLUME = 65_536;
const MAX_CLAIM_COLUMNS = 512;

// Natural terrain the Paper bridge may overwrite (subset of build.replaceable-materials).
export const NATURAL_TERRAIN = new Set([
  "grass_block", "dirt", "coarse_dirt", "rooted_dirt", "podzol", "mycelium", "sand", "red_sand", "gravel", "clay",
  "stone", "andesite", "diorite", "granite", "tuff", "deepslate", "moss_block", "snow_block", "snow", "dirt_path",
  "short_grass", "tall_grass", "fern", "large_fern", "dandelion", "poppy", "blue_orchid", "allium", "azure_bluet",
  "red_tulip", "orange_tulip", "white_tulip", "pink_tulip", "oxeye_daisy", "cornflower", "lily_of_the_valley",
  "sunflower", "lilac", "rose_bush", "peony", "dead_bush", "sweet_berry_bush", "moss_carpet", "pink_petals", "bush",
  "firefly_bush", "leaf_litter", "short_dry_grass", "tall_dry_grass", "wildflowers", "glow_lichen", "vine",
  "sandstone", "red_sandstone", "mud", "sugar_cane", "pumpkin", "melon", "brown_mushroom", "red_mushroom", "cactus",
  "azalea", "flowering_azalea", "azalea_leaves", "flowering_azalea_leaves", "mangrove_roots",
  // Mountain flanks and badlands that terraforming has to cut through.
  "terracotta", "orange_terracotta", "white_terracotta", "red_terracotta", "yellow_terracotta", "brown_terracotta", "light_gray_terracotta",
  "calcite", "dripstone_block", "basalt", "smooth_basalt", "packed_ice", "blue_ice",
  ...["coal", "iron", "copper", "gold", "redstone", "lapis", "diamond", "emerald"].flatMap(ore => [`${ore}_ore`, `deepslate_${ore}_ore`]),
  ...["oak", "spruce", "birch", "jungle", "acacia", "dark_oak", "mangrove", "cherry", "pale_oak"]
    .flatMap(wood => [`${wood}_log`, `${wood}_leaves`])
]);

const AIRY = new Set(["air", "cave_air", "void_air"]);
export const WET_CONSTRUCTION = new Set(["stone_bricks","polished_andesite","spruce_planks","dark_oak_planks","spruce_log","cobblestone","sandstone"]);
const SOIL = new Set(["grass_block", "dirt", "coarse_dirt", "rooted_dirt", "podzol", "moss_block", "mycelium"]);
const MEADOW = /^(short_grass|tall_grass|fern|large_fern|short_dry_grass|tall_dry_grass|leaf_litter|pink_petals|wildflowers|bush|firefly_bush|dandelion|poppy|blue_orchid|allium|azure_bluet|red_tulip|orange_tulip|white_tulip|pink_tulip|oxeye_daisy|cornflower|lily_of_the_valley|moss_carpet)$/;

// Mineflayer speaks 1.21.4 through ViaBackwards; the Paper registry renamed chain in 1.21.9.
/** A block state as the server names it; every request the bridge reads (apply, stamp) goes through this. */
export const paperState = (state:string) => state.replace(/^minecraft:chain(?=\[|$)/,"minecraft:iron_chain");

/**
 * Whether the observed block fulfils a target. Terrain targets are organic: any soil satisfies grass or dirt,
 * and cleared space may keep air variants or low meadow plants. Built blocks must match their base name.
 */
export function sameBlock(actual: string, target: string, strictClear = false) {
  const a = actual.replace(/^minecraft:/, "").split("[")[0], t = baseBlock(target);
  if (a === t || a === "iron_chain" && t === "chain") return true;
  if (t === "air") return AIRY.has(a) || !strictClear && MEADOW.test(a);
  if (t === "grass_block" || t === "dirt") return SOIL.has(a);
  return false;
}

/** Blocks that need their supporting wall or post in place first; they go after structure on the same level. */
const DECOR = /^(?:soul_)?lantern$|(?:banner|torch|_sign|ladder|_door|_carpet|rail|wheat|carrots|potatoes)$/;
const WALL_SUPPORT:Record<string,Position> = { north:[0,0,1],south:[0,0,-1],east:[-1,0,0],west:[1,0,0] };

/** Stance search must consider the same terrain and water replacements as the actual batch. */
export function writableTarget(bot:Bot, {position:[x,y,z],state}:Blocks[number],
  condition?:ReadonlyMap<string,string>, marine = false) {
  const p = bot.entity.position;
  const name = bot.blockAt(p.offset(x-p.x,y-p.y,z-p.z))?.name;
  if (name === undefined || sameBlock(name,state,Boolean(condition))) return false;
  if (condition) {
    const expected = condition.get(`${x},${y},${z}`);
    return expected !== undefined && (expected === name || AIRY.has(name));
  }
  return AIRY.has(name) || NATURAL_TERRAIN.has(name) || marine && name === "water" && WET_CONSTRUCTION.has(baseBlock(state));
}

export function nearbyBatch(bot: Bot, blocks: Blocks, offset: number, feet = bot.entity.position, reach = 5,
  max = 16, skip: ReadonlySet<string> = new Set(), condition?: ReadonlyMap<string, string>, marine = false): Blocks {
  const distance = ([x,y,z]: Position) => Math.hypot(x+.5-feet.x, y+.5-feet.y, z+.5-feet.z);
  const open = blocks.filter(b => distance(b.position) <= reach && !skip.has(String(b.position)) &&
    writableTarget(bot,b,condition,marine));
  const air = open.sort((a,b) => Number(b.state === "minecraft:air")-Number(a.state === "minecraft:air") ||
      Number(DECOR.test(baseBlock(a.state)))-Number(DECOR.test(baseBlock(b.state))) ||
      (a.state === "minecraft:air" ? -1 : 1) * (a.position[1] - b.position[1]) || distance(a.position) - distance(b.position));
  // Keep the entire batch volume clear of the bot's bounding box, not just individual targets.
  const sides = [
    ({position: [x]}: Blocks[number]) => x >= feet.x + .5,
    ({position: [x]}: Blocks[number]) => x+1 <= feet.x - .5,
    ({position: [,,z]}: Blocks[number]) => z >= feet.z + .5,
    ({position: [,,z]}: Blocks[number]) => z+1 <= feet.z - .5,
    ({position: [,y]}: Blocks[number]) => y >= feet.y + 2,
    ({position: [,y]}: Blocks[number]) => y+1 <= feet.y - .2
  ];
  // Paper places like a hand: each block needs a held neighbour that exists or comes earlier in the batch.
  const targets = new Map<string,string>();
  const at = (x:number,y:number,z:number) => {
    const state = targets.get(`${x},${y},${z}`);
    return state ? baseBlock(state) : bot.blockAt(feet.offset(x-feet.x,y-feet.y,z-feet.z))?.name;
  };
  const attached = ({position: [x,y,z], state}: Blocks[number]) => {
    if (state === "minecraft:air") return true;
    const name = baseBlock(state);
    const held = ([dx,dy,dz]:Position) => {
      const material = at(x+dx,y+dy,z+dz);
      return material !== undefined && !UNHELD.has(material);
    };
    if (GARDEN_PLANTS.has(name)) {
      if (state.includes("half=upper")) {
        const target = targets.get(`${x},${y-1},${z}`);
        if (target) return baseBlock(target) === name && target.includes("half=lower");
        const root = bot.blockAt(feet.offset(x-feet.x,y-1-feet.y,z-feet.z));
        return root?.name === name && root.getProperties().half === "lower";
      }
      const below = at(x,y-1,z);
      return below !== undefined && GARDEN_SOILS.has(below);
    }
    if (DECOR.test(name)) {
      if (name === "ladder" || name.includes("wall_")) {
        const facing = /facing=(north|south|east|west)/.exec(state)?.[1];
        return held(WALL_SUPPORT[facing ?? "north"]);
      }
      if (name.endsWith("_door") && state.includes("half=upper")) return at(x,y-1,z) === name;
      if (/^(wheat|carrots|potatoes)$/.test(name)) return at(x,y-1,z) === "farmland";
      return held([0,state.includes("hanging=true") ? 1 : -1,0]);
    }
    return FACES.some(held);
  };
  const seed = air.filter(b => sides.some(side => side(b)) && attached(b));
  if (!seed.length) return [];
  const first = seed[condition ? 0 : offset % seed.length];
  let clearSides = sides.filter(side => side(first));
  const pool = air.filter(b => b !== first && clearSides.some(side => side(b)));
  const batch = [first];
  targets.set(String(first.position),first.state);
  let [minX,minY,minZ] = first.position;
  let [maxX,maxY,maxZ] = first.position;
  for (let grown = true; grown && batch.length < max;) {
    grown = false;
    for (const block of pool) {
      if (batch.length >= max) break;
      if (targets.has(String(block.position)) || !clearSides.some(side => side(block)) || !attached(block)) continue;
      const [x,y,z] = block.position;
      const x0 = Math.min(minX, x), x1 = Math.max(maxX, x);
      const y0 = Math.min(minY, y), y1 = Math.max(maxY, y);
      const z0 = Math.min(minZ, z), z1 = Math.max(maxZ, z);
      const columns = (x1 - x0 + 1) * (z1 - z0 + 1);
      if (columns > MAX_CLAIM_COLUMNS || columns * (y1 - y0 + 1) > PROJECT_BATCH_MAX_VOLUME) continue;
      batch.push(block);
      targets.set(String(block.position),block.state);
      clearSides = clearSides.filter(side => side(block));
      minX = x0; maxX = x1; minY = y0; maxY = y1; minZ = z0; maxZ = z1;
      grown = true;
    }
  }
  return batch;
}

const UNHELD = new Set(["air", "cave_air", "void_air", "water", "lava", "bubble_column"]);
const FACES: Position[] = [[0,-1,0],[0,1,0],[1,0,0],[-1,0,0],[0,0,1],[0,0,-1]];

export function projectBatchRequest(world: string, projectId: string, blocks: Blocks,
  expected?: readonly (string | undefined)[]): BuildApplyRequest {
  const origin = blocks[0].position;
  if (expected && (expected.length !== blocks.length || expected.some(name => !name))) throw new Error("Missing expected material");
  const local = blocks.map(({position: [x,y,z], state},i) => ({
    position: [x-origin[0],y-origin[1],z-origin[2]] as Position, state:paperState(state),
    ...(expected ? { expectedMaterial:paperState(expected[i]!) } : {})
  }));
  return { schemaVersion: 2, requestId: randomUUID(), jobId: randomUUID(), operation: "build.apply",
    deadline: new Date(Date.now()+15_000).toISOString(), rotation: 0, world, origin, blocks: local,
    planHash: createHash("sha256").update(JSON.stringify({ projectId, world, origin, blocks: local })).digest("hex") };
}

export async function inspectBatch(reader: Reader, world: string, blocks: Blocks, notBefore: number,
  before: (string | undefined)[] = [], strictClear = false) {
  const limit = (fn: typeof Math.min): Position => [
    fn(...blocks.map(b => b.position[0])),
    fn(...blocks.map(b => b.position[1])),
    fn(...blocks.map(b => b.position[2]))
  ];
  const min = limit(Math.min), max = limit(Math.max);
  const snap = await reader.snapshot("volume", min, max, VolumeSnapshotSchema);
  const captured = Date.parse(snap.capturedAt);
  const age = Date.now() - captured;
  if (snap.bounds.world !== world || !snap.bounds.min.every((v,i) => v === min[i]) ||
      !snap.bounds.max.every((v,i) => v === max[i]) || captured < notBefore ||
      !(age >= 0 && age <= 5000)) {
    console.warn("Architect bridge readback stale");
    return "unknown";
  }
  const height = max[1]-min[1]+1, depth = max[2]-min[2]+1;
  const actual = blocks.map(({position: [x,y,z]}) =>
    snap.palette[snap.indices[((x-min[0])*depth + z-min[2])*height + y-min[1]]]?.split("[")[0]);
  const matched = actual.map((state,i) => state !== undefined && sameBlock(state,blocks[i].state,strictClear));
  if (matched.every(Boolean)) return "confirmed";
  const unchanged = actual.map((state,i) => state === paperState(before[i] ?? "minecraft:air"));
  if (unchanged.every(Boolean)) return "unchanged";
  // A stopped slice can leave a mix of both states. Never infer a partial result from a missing before-image.
  if (actual.every((_,i) => typeof before[i] === "string" && (matched[i] || unchanged[i]))) {
    return { status:"partial" as const, confirmed:matched.filter(Boolean).length };
  }
  console.warn("Architect bridge readback mismatch");
  return "unknown";
}
