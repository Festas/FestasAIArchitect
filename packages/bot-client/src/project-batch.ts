import { createHash, randomUUID } from "node:crypto";
import type { Bot } from "mineflayer";
import { VolumeSnapshotSchema, type BuildApplyRequest, type PhysicalProject, type Position } from "@festas/shared";
import type { CityArchitect } from "./architect-loop.js";

type Reader = Pick<CityArchitect, "snapshot">;
type Blocks = PhysicalProject["blocks"];

// Natural terrain the Paper bridge may overwrite (subset of build.replaceable-materials).
export const NATURAL_TERRAIN = new Set([
  "grass_block", "dirt", "coarse_dirt", "rooted_dirt", "podzol", "mycelium", "sand", "red_sand", "gravel", "clay",
  "stone", "andesite", "diorite", "granite", "tuff", "deepslate", "moss_block", "snow_block", "snow", "dirt_path",
  "short_grass", "tall_grass", "fern", "large_fern", "dandelion", "poppy", "blue_orchid", "allium", "azure_bluet",
  "red_tulip", "orange_tulip", "white_tulip", "pink_tulip", "oxeye_daisy", "cornflower", "lily_of_the_valley",
  "sunflower", "lilac", "rose_bush", "peony", "dead_bush", "sweet_berry_bush", "moss_carpet", "pink_petals", "bush",
  "firefly_bush", "leaf_litter", "short_dry_grass", "tall_dry_grass", "wildflowers", "glow_lichen", "vine"
]);

export function nearbyBatch(bot: Bot, blocks: Blocks, offset: number, feet = bot.entity.position, reach = 5,
  max = 16, skip: ReadonlySet<string> = new Set()): Blocks {
  const distance = ([x,y,z]: Position) => Math.hypot(x+.5-feet.x, y+.5-feet.y, z+.5-feet.z);
  const writable = ({position: [x,y,z], state}: Blocks[number]) => {
    const name = bot.blockAt(feet.offset(x-feet.x,y-feet.y,z-feet.z))?.name;
    return name !== undefined && "minecraft:" + name !== state && (name === "air" || NATURAL_TERRAIN.has(name));
  };
  const air = blocks.filter(b => distance(b.position) <= reach && !skip.has(String(b.position)) && writable(b))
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
  const seed = air.filter(b => sides.some(side => side(b)));
  if (!seed.length) return [];
  const first = seed[offset % seed.length];
  return seed.slice(offset % seed.length).filter(b => b.position[1] === first.position[1] &&
    sides.some(side => side(first) && side(b)))
    .reduce<Blocks>((batch, block) => {
      if (batch.length < max && sides.some(side => side(block) && batch.every(side))) batch.push(block);
      return batch;
    }, []);
}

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
      !(age >= 0 && age <= 5000)) return "unknown";
  const height = max[1]-min[1]+1, depth = max[2]-min[2]+1;
  const actual = blocks.map(({position: [x,y,z]}) =>
    snap.palette[snap.indices[((x-min[0])*depth + z-min[2])*height + y-min[1]]]?.split("[")[0]);
  if (actual.every((state,i) => state === blocks[i].state)) return "confirmed";
  if (actual.every((state,i) => state === (before[i] ?? "minecraft:air"))) return "unchanged";
  return "unknown";
}
