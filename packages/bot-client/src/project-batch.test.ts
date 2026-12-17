import test from "node:test";
import assert from "node:assert/strict";
import type { Bot } from "mineflayer";
import type { Position } from "@festas/shared";
import { validateBuildApplyRequest } from "@festas/shared";
import type { CityArchitect } from "./architect-loop.js";
import { inspectBatch, nearbyBatch, sameBlock, PROJECT_BATCH_MAX_VOLUME, projectBatchRequest } from "./project-batch.js";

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
