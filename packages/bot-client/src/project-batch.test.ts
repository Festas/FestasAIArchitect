import test from "node:test";
import assert from "node:assert/strict";
import type { Bot } from "mineflayer";
import type { Position } from "@festas/shared";
import { validateBuildApplyRequest } from "@festas/shared";
import type { CityArchitect } from "./architect-loop.js";
import { inspectBatch, nearbyBatch, projectBatchRequest } from "./project-batch.js";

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
