import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import type { Bot } from "mineflayer";
import minecraftData from "minecraft-data";
import type { Position } from "@festas/shared";
import type { BotDatabase } from "./database.js";
import { SurvivalQueue } from "./survival.js";
import { SurvivalActions, Unreachable } from "./survival-actions.js";

const require = createRequire(import.meta.url);
const { Vec3 } = require("vec3");
const { pathfinder } = require("mineflayer-pathfinder");
const registry = minecraftData("1.21.4");
const Block = require("prismarine-block")(registry);
const bounds = { world: "world", min: [-20, 50, -20] as Position, max: [20, 80, 20] as Position };
const job = { id: "harvest", purpose: "residence", mode: "AUTONOMOUS_SURVIVAL" as const,
  blocks: [{ position: [0, 65, 0] as Position, state: "minecraft:oak_planks" }] };

function fixture(allowed: (p: Position) => Promise<boolean> = async () => true) {
  const meta = new Map<string, string>();
  const db = { getArchitectMeta: (k: string) => meta.get(k),
    setArchitectMeta: (k: string, v: string) => meta.set(k, v), listArchitectCells: () => [] } as unknown as BotDatabase;
  const world = new Map<string, number>();
  const items: { name: string; count: number }[] = [];
  const cuts: string[] = [];
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
  const put = (x: number, y: number, z: number, name: string, state = registry.blocksByName[name].defaultState) =>
    world.set(key(x, y, z), state);
  const tree = (x: number, z: number, persistent = false, height = 3) => {
    for (let y = 65; y < 65 + height; y++) put(x, y, z, "oak_log");
    const leaf = registry.blocksByName.oak_leaves;
    const state = Array.from({ length: leaf.maxStateId - leaf.minStateId + 1 }, (_, i) => leaf.minStateId + i)
      .find(id => Block.fromStateId(id, 0).getProperties().persistent === persistent)!;
    put(x, 65 + height, z, "oak_leaves", state);
  };
  const bot = Object.assign(new EventEmitter(), {
    registry, entity: { position: new Vec3(.5, 65, .5), onGround: true }, entities: {},
    game: { gameMode: "survival", minY: -64 }, health: 20, inventory: { items: () => items },
    world: { raycast: () => null }, clearControlStates() {},
    blockAt(p: { x: number; y: number; z: number }) {
      const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
      const state = world.get(key(x, y, z)) ?? registry.blocksByName[y === 64 ? "grass_block" : "air"].defaultState;
      const block = Block.fromStateId(state, 0);
      block.position = new Vec3(x, y, z);
      return block;
    },
    findBlocks: () => [new Vec3(8, 65, 0)],
    canSeeBlock: () => true, canDigBlock: () => true,
    async dig(block: { position: { x: number; y: number; z: number } }) {
      const { x, y, z } = block.position;
      cuts.push(key(x, y, z));
      put(x, y, z, "air");
      Object.assign(bot.entities, { drop: { name: "item", position: new Vec3(x + .5, 65, z + .5),
        getDroppedItem: () => ({ name: "oak_log" }) } });
    }
  });
  pathfinder(bot);
  const finder = bot as unknown as Bot;
  let destination: { x: number; y: number; z: number } | undefined;
  const getPath = finder.pathfinder.getPathFromTo.bind(finder.pathfinder);
  finder.pathfinder.getPathFromTo = function* (...args) {
    for (const result of getPath(...args)) {
      if (result.result.status === "success") destination = result.result.path.at(-1) ?? finder.entity.position;
      yield result;
    }
  };
  finder.pathfinder.goto = async () => {
    assert.ok(destination);
    finder.entity.position = new Vec3(destination.x + .5, destination.y, destination.z + .5);
    if (Object.keys(bot.entities).length && finder.entity.position.distanceTo(new Vec3(8.5, 65, .5)) < 1) {
      items.push({ name: "oak_log", count: 1 });
      delete (bot.entities as Record<string, unknown>).drop;
    }
  };
  return { bot: finder, db, tree, put, cuts, items, queue: () => new SurvivalQueue(finder, db, bounds, allowed, () => true) };
}

function useWorldRays(bot: Bot) {
  const World = require("prismarine-world")("1.21.4");
  const world = new World(null).sync;
  world.getBlock = bot.blockAt.bind(bot);
  bot.world.raycast = (...args) => world.raycast(...args);
}

test("the real Pathfinder walks down a two-block step but refuses a three-block drop", async () => {
  for (const height of [2, 3]) {
    const f = fixture();
    f.put(0, 64 + height, 0, "stone");
    f.bot.entity.position = new Vec3(.5, 65 + height, .5);
    const actions = new SurvivalActions(f.bot, bounds, async () => true, () => true);
    if (height === 2) {
      await actions.travel([2,65,0]);
      assert.deepEqual(f.bot.entity.position.floored(), new Vec3(2,65,0));
    } else await assert.rejects(actions.travel([2,65,0]), Unreachable);
    assert.deepEqual(f.cuts, []);
  }
});

test("return navigation uses a proven loaded endpoint when the destination chunk is absent", async () => {
  const f = fixture();
  const blockAt = f.bot.blockAt;
  f.bot.blockAt = (point, extra) => point.x >= 12 || point.x < 0 || Math.abs(point.z) > 2
    ? null : blockAt(point, extra);
  const checked: Position[] = [];
  const actions = new SurvivalActions(f.bot, bounds, async position => { checked.push(position); return true; }, () => true);
  await actions.travelToward([18,65,0]);
  assert.deepEqual(f.bot.entity.position.floored(), new Vec3(11,65,0));
  assert.deepEqual(checked, [[11,65,0]]);
  assert.deepEqual(f.cuts, []);
});

test("1.21.4 registry and pathfinder harvest a natural tree and collect its drop", async () => {
  const f = fixture();
  f.tree(8, 0);
  for (let i = 0; i < 6 && !f.items.length; i++) await f.queue().tick(job);
  assert.deepEqual(f.cuts, ["8,65,0", "8,66,0", "8,67,0"]);
  assert.ok(f.items.some(item => item.name === "oak_log"));
});

test("harvest digs the visible log face when the center sight probe rejects it", async () => {
  const f = fixture();
  f.tree(8, 0);
  f.bot.entity.position = new Vec3(6.5, 65, .5);
  f.bot.canSeeBlock = () => false;
  useWorldRays(f.bot);
  const dig = f.bot.dig;
  f.bot.dig = async (block, _forceLook?: boolean | "ignore", face?: "auto" | "raycast" | typeof f.bot.entity.position) => {
    assert.deepEqual(face, new Vec3(-1, 0, 0));
    await dig(block);
  };
  assert.equal(await f.queue().tick(job), "pending");
  assert.deepEqual(f.cuts, ["8,65,0"]);
});

test("harvest clears only the natural grove leaf blocking the ray and rechecks its claim", async () => {
  for (const [allowLeaf, start] of [[false, 6.5], [true, 6.5], [true, .5]] as const) {
    const f = fixture(async p => allowLeaf || p[0] !== 7);
    f.tree(8, 0);
    f.bot.entity.position = new Vec3(start, 65, .5);
    f.bot.canSeeBlock = () => false;
    for (const [x,z] of [[7,0], [9,0], [8,1], [8,-1]]) {
      for (let y = 65; y <= 66; y++) f.put(x, y, z, "oak_leaves");
    }
    useWorldRays(f.bot);
    assert.equal(await f.queue().tick(job), allowLeaf ? "pending" : "blocked");
    assert.deepEqual(f.cuts, allowLeaf ? ["7,66,0"] : []);
  }
});

test("1.21.4 fixture leaves denied trees and persistent foliage untouched", async () => {
  const denied = fixture(async p => p[0] !== 8);
  denied.tree(8, 0);
  assert.equal(await denied.queue().tick(job), "blocked");
  assert.deepEqual(denied.cuts, []);
  const placed = fixture();
  placed.tree(8, 0, true);
  assert.equal(await placed.queue().tick(job), "blocked");
  assert.deepEqual(placed.cuts, []);
});

test("grove diagnostics distinguish no nearby logs from rejected tree shapes", async t => {
  const warn = t.mock.method(console, "warn", () => {});
  const empty = fixture();
  empty.bot.findBlocks = () => [];
  assert.equal(await empty.queue().tick(job), "blocked");
  const malformed = fixture();
  malformed.tree(8, 0, true);
  assert.equal(await malformed.queue().tick(job), "blocked");
  assert.deepEqual(warn.mock.calls.map(c => c.arguments[0]).filter(s => s.startsWith("Architect grove search ")),
    ["Architect grove search no-logs", "Architect grove search shape"]);
});

test("harvest allows a one-block natural bank at the root, but not a wall or persistent adjacent foliage", async () => {
  for (const [neighbor, above, permitted] of [
    ["grass_block", "air", true], ["grass_block", "stone", false], ["stone_bricks", "air", false],
    ["oak_leaves", "air", false]
  ] as const) {
    const f = fixture();
    f.tree(8, 0);
    const leaf = registry.blocksByName.oak_leaves;
    const persistent = Array.from({ length: leaf.maxStateId - leaf.minStateId + 1 }, (_, i) => leaf.minStateId + i)
      .find(id => Block.fromStateId(id, 0).getProperties().persistent === true);
    f.put(9, 65, 0, neighbor, neighbor === "oak_leaves" ? persistent : undefined);
    f.put(9, 66, 0, above);
    assert.equal(await f.queue().tick(job), permitted ? "pending" : "blocked");
    assert.deepEqual(f.cuts, permitted ? ["8,65,0"] : []);
  }
});

test("after a restarted harvest turn the queue tries a fifth tree rather than repeating denied candidates", async () => {
  const f = fixture(async p => p[0] !== 8);
  const candidates = [[8,0], [8,5], [8,-5], [8,10], [12,0]];
  for (const [x,z] of candidates) f.tree(x, z);
  f.bot.findBlocks = () => candidates.map(([x,z]) => new Vec3(x,65,z));
  assert.equal(await f.queue().tick(job), "blocked");
  assert.deepEqual(f.cuts, []);
  assert.equal(await f.queue().tick(job), "pending");
  assert.deepEqual(f.cuts, ["12,65,0"]);
});

test("a six-block oak in an unused corner is harvestable without touching the actual active footprint", async () => {
  const f = fixture();
  f.tree(3, 0);
  f.tree(8, 0, false, 6);
  f.bot.findBlocks = () => [new Vec3(3,65,0), new Vec3(8,65,0)];
  Object.assign(f.db, { listArchitectCells: () => [{ i: 0, j: 0, state: "pending", jobId: job.id }] });
  assert.equal(await f.queue().tick(job), "pending");
  assert.deepEqual(f.cuts, ["8,65,0"]);
});

test("harvest reports bounded, redacted failure categories", async () => {
  const cases = ["claim", "claim-error", "path", "sight", "dig", "readback"] as const;
  for (const scenario of cases) {
    const reason = scenario === "claim-error" ? "claim" : scenario === "readback" ? "dig" : scenario;
    const f = fixture(async () => {
      if (scenario === "claim-error") throw new Error("private diagnostic detail");
      return scenario !== "claim";
    });
    f.tree(8, 0);
    if (scenario === "path") f.bot.pathfinder.getPathFromTo = function* () {
      yield { result: { status: "noPath", path: [], cost: 0, time: 0, visitedNodes: 0, generatedNodes: 0 },
        astarContext: null } as never;
    };
    if (scenario === "sight") {
      f.bot.canSeeBlock = () => false;
      f.bot.world.raycast = () => ({}) as never;
    }
    if (scenario === "dig") f.bot.canDigBlock = () => false;
    if (scenario === "readback") f.bot.dig = async () => {};
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (...args) => { warnings.push(args.join(" ")); };
    try { assert.equal(await f.queue().tick(job), "blocked"); }
    finally { console.warn = original; }
    assert.ok(warnings.includes(`Architect harvest failure (${reason})`), warnings.join("\n"));
    assert.ok(warnings.every(w => !w.includes("8,65,0") && !w.includes("private diagnostic detail")));
    assert.deepEqual(f.cuts, []);
  }
});
