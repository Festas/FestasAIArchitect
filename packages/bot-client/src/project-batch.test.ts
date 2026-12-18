import test from "node:test";
import assert from "node:assert/strict";
import type { Bot } from "mineflayer";
import type { Position } from "@festas/shared";
import { validateBuildApplyRequest } from "@festas/shared";
import type { CityArchitect } from "./architect-loop.js";
import { inspectBatch, nearbyBatch, sameBlock, PROJECT_BATCH_MAX_VOLUME, projectBatchRequest } from "./project-batch.js";

test("a scaffold removal binds the observed material to the request and cannot clear a changed support", () => {
  const bot = {
    entity:{position:{x:.5,y:65,z:.5,offset:(x:number) => x+.5}},
    blockAt:(x:number) => ({name:x === 1 ? "dirt" : "sand"})
  } as unknown as Bot;
  const clear = [1,2].map(x => ({position:[x,65,0] as Position,state:"minecraft:air"}));
  const expected = new Map(clear.map(b => [String(b.position),"dirt"]));
  const blocks = nearbyBatch(bot,clear,0,bot.entity.position,47,256,new Set(),expected);
  assert.deepEqual(blocks,[clear[0]]);
  const request = validateBuildApplyRequest(projectBatchRequest("world","unrig",blocks,["minecraft:dirt"]));
  assert.equal(request.blocks[0].expectedMaterial,"minecraft:dirt");
  assert.notEqual(request.planHash,projectBatchRequest("world","unrig",blocks).planHash);
  assert.throws(() => validateBuildApplyRequest(projectBatchRequest("world","unrig",blocks,["minecraft:dirt[x=y]"])));
  assert.throws(() => projectBatchRequest("world","unrig",blocks,[undefined]));
});

test("journaled writes use only nearby air from the blueprint and exclude the bot's column", () => {
  const stone = (x: number, y: number, z: number) => ({
    position: [x,y,z] as Position, state: "minecraft:cobblestone"
  });
  const bot = {
    entity: { position: { x: .5, y: 65, z: .5, offset: (x: number) => x + .5 } },
    blockAt: (x: number) => ({ name: x === 2 ? "chest" : "air" })
  } as unknown as Bot;
  const blocks = [stone(0,65,0), stone(1,65,0), stone(2,65,0), stone(3,65,0), stone(20,65,0)];
  const batch = nearbyBatch(bot, blocks, 0);
  assert.deepEqual(batch, [blocks[1], blocks[3]]);
  const request = validateBuildApplyRequest(projectBatchRequest("world", "depot", batch), 512);
  assert.deepEqual(request.origin, [1,65,0]);
  assert.deepEqual(request.blocks.map(b => b.position), [[0,0,0],[2,0,0]]);
});

test("only fresh Paper volume evidence confirms blocks of a submitted batch", async () => {
  const blocks = [{ position: [1,65,0] as Position, state: "minecraft:oak_log" },
    { position: [3,65,0] as Position, state: "minecraft:cobblestone" }];
  let indices = [1,0,2];
  let capturedAt = new Date().toISOString();
  const reader: Pick<CityArchitect, "snapshot"> = {
    async snapshot(op, min, max, schema) {
      assert.equal(op, "volume");
      assert.deepEqual(min, [1,65,0]);
      assert.deepEqual(max, [3,65,0]);
      return schema.parse({ schemaVersion: 1, snapshotId: crypto.randomUUID(), claimRevision: "a",
        bounds: {world: "world", min, max}, capturedAt, indices,
        palette: ["minecraft:air", "minecraft:oak_log[axis=y]", "minecraft:cobblestone"] });
    }
  };
  assert.equal(await inspectBatch(reader, "world", blocks, 0), "confirmed");
  assert.equal(await inspectBatch(reader, "world", blocks, Date.parse(capturedAt) + 1), "unknown");
  indices = [1,0,0];
  assert.equal(await inspectBatch(reader, "world", blocks, 0), "unknown");
  indices = [0,0,0];
  assert.equal(await inspectBatch(reader, "world", blocks, 0), "unchanged");
  indices = [1,0,2];
  capturedAt = new Date(0).toISOString();
  assert.equal(await inspectBatch(reader, "world", blocks, 0), "unknown");
});

test("an extended bridge reach also writes over natural terrain but never over other blocks", () => {
  const plank = (x: number) => ({ position: [x,64,0] as Position, state: "minecraft:oak_planks" });
  const names: Record<number, string> = { 10: "grass_block", 20: "short_grass", 30: "chest", 40: "oak_planks", 60: "air" };
  const bot = {
    entity: { position: { x: .5, y: 65, z: .5, offset: (x: number) => x + .5 } },
    blockAt: (x: number) => ({ name: names[x] })
  } as unknown as Bot;
  const blocks = [plank(10), plank(20), plank(30), plank(40), plank(60)];
  assert.deepEqual(nearbyBatch(bot, blocks, 0), []);
  assert.deepEqual(nearbyBatch(bot, blocks, 0, bot.entity.position, 47), [blocks[0], blocks[1]]);
});

test("readback treats the recorded terrain as unchanged", async () => {
  const blocks = [{ position: [1,64,0] as Position, state: "minecraft:oak_planks" }];
  const capturedAt = new Date().toISOString();
  const reader: Pick<CityArchitect, "snapshot"> = {
    async snapshot(_op, min, max, schema) {
      return schema.parse({ schemaVersion: 1, snapshotId: crypto.randomUUID(), claimRevision: "a",
        bounds: {world: "world", min, max}, capturedAt, indices: [0], palette: ["minecraft:grass_block[snowy=false]"] });
    }
  };
  assert.equal(await inspectBatch(reader, "world", blocks, 0), "unknown");
  assert.equal(await inspectBatch(reader, "world", blocks, 0, ["minecraft:grass_block"]), "unchanged");
});

test("a mixed readback counts only observed targets and requires evidence for every remaining position", async () => {
  const blocks = [0,1,2].map(z => ({ position:[1,64,z] as Position, state:"minecraft:stone_bricks" }));
  const before = ["minecraft:air","minecraft:grass_block","minecraft:air"];
  let indices = [1,2,1];
  const reader: Pick<CityArchitect, "snapshot"> = {
    async snapshot(_op,min,max,schema) {
      return schema.parse({schemaVersion:1,snapshotId:crypto.randomUUID(),claimRevision:"a",
        bounds:{world:"world",min,max},capturedAt:new Date().toISOString(),indices,
        palette:["minecraft:air","minecraft:stone_bricks","minecraft:grass_block","minecraft:glass"]});
    }
  };
  assert.deepEqual(await inspectBatch(reader,"world",blocks,0,before),{ status:"partial",confirmed:2 });
  indices = [1,3,1];
  assert.equal(await inspectBatch(reader,"world",blocks,0,before),"unknown","unrelated change");
  indices = [1,2,0];
  assert.equal(await inspectBatch(reader,"world",blocks,0,before.slice(0,2)),"unknown","lost before-material");
  assert.equal(await inspectBatch(reader,"world",blocks,Date.now()+60_000,before),"unknown","stale volume");
});

test("batches grow only from held neighbours and respect size limits and skipped positions", () => {
  const stone = (x: number) => ({ position: [x,64,0] as Position, state: "minecraft:cobblestone" });
  const bot = {
    entity: { position: { x: .5, y: 65, z: .5, offset: (x: number) => x + .5 } },
    blockAt: (x: number) => ({ name: x === 0 ? "stone" : "air" })
  } as unknown as Bot;
  const blocks = [stone(1), stone(2), stone(3), stone(5)];
  assert.deepEqual(nearbyBatch(bot, blocks, 0), blocks.slice(0, 3));
  assert.deepEqual(nearbyBatch(bot, blocks, 0, bot.entity.position, 5, 1), [blocks[0]]);
  assert.deepEqual(nearbyBatch(bot, blocks, 0, bot.entity.position, 5, 16, new Set([String(blocks[0].position)])), []);
});

test("sparse landmark batches fit the write and readback bounding volume", () => {
  const position = {
    x: .5, y: 65, z: .5,
    offset: (_x: number, y: number, _z: number) => 65 + y
  };
  const bot = {
    entity: { position },
    blockAt: (y: number) => ({ name: y === 64 ? "stone" : "air" })
  } as unknown as Bot;
  const blocks = ([[1, 65, 0], [31, 65, 0], [1, 65, 31], [31, 65, 31]] satisfies Position[])
    .map(position => ({ position, state: "minecraft:stone_bricks" }));
  for (let offset = 0; offset < blocks.length; offset++) {
    const batch = nearbyBatch(bot, blocks, offset, bot.entity.position, 47, 48);
    assert.ok(batch.includes(blocks[offset]));
    assert.ok(batch.length > 0 && batch.length < blocks.length);
    assert.doesNotThrow(() => validateBuildApplyRequest(
      projectBatchRequest("world", "landmark", batch), PROJECT_BATCH_MAX_VOLUME
    ));
  }
});

test("terrain targets are organic: soil, air variants and meadow plants satisfy cleared or levelled ground", () => {
  assert.ok(sameBlock("cave_air", "minecraft:air"));
  assert.ok(sameBlock("short_grass", "minecraft:air"));
  assert.ok(sameBlock("minecraft:dirt", "minecraft:grass_block[snowy=false]"));
  assert.ok(sameBlock("grass_block", "minecraft:dirt"));
  assert.ok(!sameBlock("oak_log", "minecraft:air"));
  assert.ok(!sameBlock("dirt", "minecraft:oak_planks"));
  assert.ok(sameBlock("oak_stairs", "minecraft:oak_stairs[facing=east]"));
});

test("dense sections fill multiple layers in one verified RPC without counting distant air", () => {
  const feet = { x: .5, y: 65, z: .5, offset: (_x: number, dy: number) => 65 + dy };
  const bot = { entity: { position: feet }, blockAt: (y: number) => ({ name: y < 65 ? "stone" : "air" }) } as unknown as Bot;
  const wall = Array.from({ length: 640 }, (_, k) => ({
    position: [3 + k % 16, 65 + Math.floor(k / 16), 2] as Position, state: "minecraft:stone_bricks"
  }));
  const batch = nearbyBatch(bot, wall, 0, undefined, 47, 512);
  assert.equal(batch.length, 512);
  assert.equal(batch.at(-1)?.position[1], 96);
  assert.equal(validateBuildApplyRequest(projectBatchRequest("world", "wall", batch), PROJECT_BATCH_MAX_VOLUME).blocks.length, 512);
});

test("orientation-specific supports, crop beds and both door halves precede their fixtures", () => {
  const feet = {x:0,y:65,z:0,offset:(x:number,y:number,z:number) => [x,y+65,z]};
  const bot = {entity:{position:feet},blockAt:([,y]:Position) => ({name:y < 65 ? "stone" : "air"})} as unknown as Bot;
  const put = (x:number,y:number,state:string) => ({position:[x,y,0] as Position,state:`minecraft:${state}`});
  const blocks = [
    put(2,66,"ladder[facing=east]"), put(2,65,"stone"), put(1,66,"stone"), put(1,65,"stone"),
    put(3,65,"lantern[hanging=true]"), put(3,66,"chain[axis=y]"), put(3,67,"stone"),
    put(4,66,"wheat"), put(4,65,"farmland"), put(5,66,"oak_door[half=upper]"), put(5,65,"oak_door[half=lower]"),
    put(6,66,"rail"), put(7,65,"stone"), put(7,66,"red_wall_banner[facing=north]")
  ];
  const batch = nearbyBatch(bot,blocks,0,undefined,47,512);
  for (const [support,fixture] of [[2,0],[5,4],[8,7],[10,9]]) {
    assert.ok(batch.includes(blocks[support]) && batch.indexOf(blocks[support]) < batch.indexOf(blocks[fixture]));
  }
  for (const k of [11,13]) assert.ok(!batch.includes(blocks[k]));
  const rigging = projectBatchRequest("world","hull",[blocks[5]]);
  assert.equal(rigging.blocks[0].state,"minecraft:iron_chain[axis=y]");
  assert.ok(sameBlock("minecraft:iron_chain[axis=y]",blocks[5].state));
  assert.equal(projectBatchRequest("world","unrig",[put(3,66,"air")],["minecraft:chain"]).blocks[0].expectedMaterial,
    "minecraft:iron_chain");
});

test("a flower needs soil below it even with a solid wall beside it; a new bed can lead the same packet", () => {
  const feet = { x:0,y:65,z:0,offset:(x:number,y:number,z:number) => [x,y+65,z] };
  const bot = {entity:{position:feet},blockAt:([x,y,z]:Position) => ({
    name:z || y < 64 ? "stone" : y === 64 ? x === 2 ? "mossy_cobblestone" : "gravel" : "air"
  })} as unknown as Bot;
  const put = (x:number,y:number,state:string) => ({position:[x,y,0] as Position,state:`minecraft:${state}`});
  const blocks = [put(1,65,"fern"),put(2,65,"blue_orchid"),put(3,65,"fern"),put(3,64,"moss_block"),
    put(4,66,"large_fern[half=upper]"),put(4,65,"large_fern[half=lower]"),put(4,64,"dirt")];
  const batch = nearbyBatch(bot,blocks,0,undefined,47,512);
  assert.deepEqual(batch,[blocks[3],blocks[6],blocks[2],blocks[5],blocks[4]]);
  const orphan = put(4,67,"large_fern[half=upper]");
  assert.ok(!nearbyBatch(bot,[...blocks,orphan],0,undefined,47,512).includes(orphan));
});

test("renewal clears only recorded materials at their recorded positions, top down even without supports", () => {
  const feet = { x: .5, y: 65, z: .5, offset: (x: number, y: number) => [x + .5, y + 65] };
  const bot = { entity: { position: feet }, blockAt: ([x]: number[]) =>
    ({ name: x === 1 ? "chest" : x === 2 ? "oak_log" : x === 3 ? "glass" : "air" }) } as unknown as Bot;
  const blocks = ([[1,66,0],[2,67,0],[2,68,0],[3,67,0]] satisfies Position[])
    .map(position => ({ position, state: "minecraft:air" }));
  const mask = new Map([["1,66,0", "oak_log"], ["2,68,0", "oak_log"], ["3,67,0", "glass"]]);
  assert.deepEqual(nearbyBatch(bot, blocks, 0, undefined, 47, 64, new Set(), mask), [blocks[2], blocks[3]]);
});

test("only a surveyed marine project can place a solid hull into water", () => {
  const feet = { x:.5,y:65,z:.5,offset: (_dx: number,dy: number) => 65+dy };
  const bot = { entity: {position:feet},blockAt: (y: number) => ({ name:y < 62 ? "stone" : "water" }) } as unknown as Bot;
  const hull = [{ position:[2,62,0] as Position, state:"minecraft:spruce_planks" }];
  assert.equal(nearbyBatch(bot,hull,0).length,0);
  assert.deepEqual(nearbyBatch(bot,hull,0,undefined,5,16,new Set(),undefined,true),hull);
  hull[0].state = "minecraft:air";
  assert.equal(nearbyBatch(bot,hull,0,undefined,5,16,new Set(),undefined,true).length,0);
});
