import { createHash, randomUUID } from "node:crypto";
import type { Bot } from "mineflayer";
import { baseBlock, VolumeSnapshotSchema, type BuildApplyRequest, type PhysicalProject, type Position } from "@festas/shared";
import type { CityArchitect } from "./architect-loop.js";

type Reader = Pick<CityArchitect, "snapshot">;
type Blocks = PhysicalProject["blocks"];
export const PROJECT_BATCH_MAX_VOLUME = 512;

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
  ...["oak", "spruce", "birch", "jungle", "acacia", "dark_oak", "mangrove", "cherry", "pale_oak"]
    .flatMap(wood => [`${wood}_log`, `${wood}_leaves`])
]);

const AIRY = new Set(["air", "cave_air", "void_air"]);
const SOIL = new Set(["grass_block", "dirt", "coarse_dirt", "rooted_dirt", "podzol", "moss_block", "mycelium"]);
const MEADOW = /^(short_grass|tall_grass|fern|large_fern|short_dry_grass|tall_dry_grass|leaf_litter|pink_petals|wildflowers|bush|firefly_bush|dandelion|poppy|blue_orchid|allium|azure_bluet|red_tulip|orange_tulip|white_tulip|pink_tulip|oxeye_daisy|cornflower|lily_of_the_valley|moss_carpet)$/;

/**
 * Whether the observed block fulfils a target. Terrain targets are organic: any soil satisfies grass or dirt,
 * and cleared space may keep air variants or low meadow plants. Built blocks must match their base name.
 */
export function sameBlock(actual: string, target: string) {
  const a = actual.replace(/^minecraft:/, "").split("[")[0], t = baseBlock(target);
  if (a === t) return true;
  if (t === "air") return AIRY.has(a) || MEADOW.test(a);
  if (t === "grass_block" || t === "dirt") return SOIL.has(a);
  return false;
}

/** Blocks that need their supporting wall or post in place first; they go after structure on the same level. */
const DECOR = /(lantern|banner|torch|_sign)$/;

export function nearbyBatch(bot: Bot, blocks: Blocks, offset: number, feet = bot.entity.position, reach = 5,
  max = 16, skip: ReadonlySet<string> = new Set()): Blocks {
  const distance = ([x,y,z]: Position) => Math.hypot(x+.5-feet.x, y+.5-feet.y, z+.5-feet.z);
  const writable = ({position: [x,y,z], state}: Blocks[number]) => {
    const name = bot.blockAt(feet.offset(x-feet.x,y-feet.y,z-feet.z))?.name;
    return name !== undefined && !sameBlock(name, state) && (AIRY.has(name) || NATURAL_TERRAIN.has(name));
  };
  const open = blocks.filter(b => distance(b.position) <= reach && !skip.has(String(b.position)) && writable(b));
  const structural = Math.min(...open.filter(b => !DECOR.test(baseBlock(b.state))).map(b => b.position[1]));
  const air = open.filter(b => !DECOR.test(baseBlock(b.state)) || b.position[1] < structural)
    .sort((a,b) => a.position[1] - b.position[1] || distance(a.position) - distance(b.position));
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
  const held = ([x,y,z]: Position) => {
    const name = bot.blockAt(feet.offset(x-feet.x,y-feet.y,z-feet.z))?.name;
    return name !== undefined && !UNHELD.has(name);
  };
  const attached = ({position: [x,y,z]}: Blocks[number], batch: ReadonlySet<string>) =>
    FACES.some(([dx,dy,dz]) => batch.has(String([x+dx,y+dy,z+dz])) || held([x+dx,y+dy,z+dz]));
  const seed = air.filter(b => sides.some(side => side(b)) && attached(b, new Set()));
  if (!seed.length) return [];
  const first = seed[offset % seed.length];
  const pool = air.filter(b => b !== first && b.position[1] === first.position[1] && sides.some(side => side(first) && side(b)));
  const batch = [first];
  const keys = new Set([String(first.position)]);
  let [minX,,minZ] = first.position;
  let [maxX,,maxZ] = first.position;
  for (let grown = true; grown && batch.length < max;) {
    grown = false;
    for (const block of pool) {
      if (batch.length >= max) break;
      if (keys.has(String(block.position)) || !sides.some(side => side(block) && batch.every(side)) ||
          !attached(block, keys)) continue;
      const [x,,z] = block.position;
      const x0 = Math.min(minX, x), x1 = Math.max(maxX, x);
      const z0 = Math.min(minZ, z), z1 = Math.max(maxZ, z);
      // A batch is one layer, so its footprint is also its build volume.
      if ((x1 - x0 + 1) * (z1 - z0 + 1) > PROJECT_BATCH_MAX_VOLUME) continue;
      batch.push(block);
      keys.add(String(block.position));
      minX = x0; maxX = x1; minZ = z0; maxZ = z1;
      grown = true;
    }
  }
  return batch;
}

const UNHELD = new Set(["air", "cave_air", "void_air", "water", "lava", "bubble_column"]);
const FACES: Position[] = [[0,-1,0],[0,1,0],[1,0,0],[-1,0,0],[0,0,1],[0,0,-1]];

export function projectBatchRequest(world: string, projectId: string, blocks: Blocks): BuildApplyRequest {
  const origin = blocks[0].position;
  const local = blocks.map(({position: [x,y,z], state}) => ({
    position: [x-origin[0],y-origin[1],z-origin[2]] as Position, state
  }));
  return { schemaVersion: 2, requestId: randomUUID(), jobId: randomUUID(), operation: "build.apply",
    deadline: new Date(Date.now()+15_000).toISOString(), rotation: 0, world, origin, blocks: local,
    planHash: createHash("sha256").update(JSON.stringify({ projectId, world, origin, blocks: local })).digest("hex") };
}

export async function inspectBatch(reader: Reader, world: string, blocks: Blocks, notBefore: number,
  before: (string | undefined)[] = []) {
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
  if (actual.every((state,i) => state !== undefined && sameBlock(state, blocks[i].state))) return "confirmed";
  if (actual.every((state,i) => state === (before[i] ?? "minecraft:air"))) return "unchanged";
  console.warn("Architect bridge readback mismatch");
  return "unknown";
}
