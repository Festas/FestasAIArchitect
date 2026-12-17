import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import type { Bot } from "mineflayer";
import minecraftData from "minecraft-data";
import { captureNavigation, replayNavigation } from "./navigation-capture.js";

const require = createRequire(import.meta.url);
const { Vec3 } = require("vec3");
const registry = minecraftData("1.21.4");
const Block = require("prismarine-block")(registry);

function world(origin: number, wall = false): Bot {
  return {
    version: "1.21.4",
    entity: { position: new Vec3(origin - 6.5, 65, origin + .5), eyeHeight: 1.62, onGround: true },
    inventory: { items: () => [{ name: "oak_log", count: 2 }, { name: "private_item", count: 1 }] },
    blockAt(p: { x: number; y: number; z: number }) {
      const x = Math.floor(p.x) - origin, y = Math.floor(p.y), z = Math.floor(p.z) - origin;
      const name = x === 0 && y === 65 && z === 0 ? "oak_log" :
        wall && x === -3 && y >= 60 && y <= 70 ? "stone" : y === 64 ? "grass_block" : "air";
      return Block.fromStateId(registry.blocksByName[name].defaultState, 0);
    }
  } as unknown as Bot;
}

test("capture is bounded, translated and replay searches real 1.21.4 block shapes without moving", async () => {
  const first = captureNavigation(world(10000), [10000, 65, 10000], "dig");
  const second = captureNavigation(world(-10000), [-10000, 65, -10000], "dig");
  assert.deepEqual(first, second);
  assert.equal(first.states.length, 17 * 11 * 17);
  assert.deepEqual(first.stock, [2, 0, 0, 0]);
  assert.ok(!JSON.stringify(first).includes("10000"));
  assert.ok(!JSON.stringify(first).includes("private_item"));
  const result = await replayNavigation(JSON.parse(JSON.stringify(first)));
  assert.equal(result.outcome, "path-found");
  assert.ok(result.pathLength > 0);
});

test("capture rejects missing chunks and replay rejects malformed or oversized input", async () => {
  const bot = world(0);
  bot.blockAt = () => null;
  assert.throws(() => captureNavigation(bot, [0, 65, 0], "dig"));
  const capture = captureNavigation(world(0), [0, 65, 0], "dig");
  await assert.rejects(replayNavigation({ ...capture, states: [...capture.states, 0] }));
  await assert.rejects(replayNavigation({ ...capture, states: capture.states.map(() => -1) }));
  await assert.rejects(replayNavigation({ ...capture, identity: "private" }));
  await assert.rejects(replayNavigation({ ...capture, stock: [2, 0, 0, 999999] }));
});

test("replay does not claim that a path exists through a sealed wall", async () => {
  const capture = captureNavigation(world(0, true), [0, 65, 0], "dig");
  const result = await replayNavigation(capture);
  assert.equal(result.outcome, "unreachable");
});
