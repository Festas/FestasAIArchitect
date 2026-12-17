import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import type { Bot } from "mineflayer";
import minecraftData from "minecraft-data";
import type { Position } from "@festas/shared";
import { SurvivalActions, SightUnavailable, Unreachable } from "./survival-actions.js";

const require = createRequire(import.meta.url);
const { Vec3 } = require("vec3");
const { pathfinder } = require("mineflayer-pathfinder");
const registry = minecraftData("1.21.4");
const Block = require("prismarine-block")(registry);
const World = require("prismarine-world")("1.21.4");
const min: Position = [-8, -5, -8];
const max: Position = [8, 5, 8];
const size = 17 * 11 * 17;
const bounds = { world: "fixture", min, max };

export type NavigationCapture = {
  schemaVersion: 1;
  protocol: "1.21.4";
  mode: "dig" | "use";
  start: Position;
  eyeHeight: number;
  stock: [number, number, number, number];
  states: number[];
};

const stockNames = ["oak_log", "oak_planks", "cobblestone", "chest"] as const;

function validPosition(p: unknown): p is Position {
  return Array.isArray(p) && p.length === 3 && p.every((n, i) =>
    typeof n === "number" && Number.isFinite(n) && n >= min[i] && n < max[i] + 1);
}

/** Explicit, read-only capture. No files, network, entities, block entities or absolute positions. */
export function captureNavigation(bot: Bot, target: Position, mode: "dig" | "use"): NavigationCapture {
  if (bot.version !== "1.21.4" || !target.every(Number.isSafeInteger) || target.length !== 3 ||
    (mode !== "dig" && mode !== "use") || !bot.entity.onGround) throw new Error("Invalid capture input");
  const { x, y, z } = bot.entity.position;
  const start: Position = [x - target[0], y - target[1], z - target[2]];
  const eyeHeight = (bot.entity as typeof bot.entity & { eyeHeight?: number }).eyeHeight;
  if (!validPosition(start) || typeof eyeHeight !== "number" ||
    !Number.isFinite(eyeHeight) || eyeHeight < 0 || eyeHeight > 3)
    throw new Error("Invalid capture position");
  const stock: NavigationCapture["stock"] = [0, 0, 0, 0];
  for (const item of bot.inventory.items()) {
    const index = stockNames.findIndex(name => name === item.name);
    if (index >= 0) {
      if (!Number.isSafeInteger(item.count) || item.count < 0) throw new Error("Invalid capture inventory");
      stock[index] += item.count;
      if (stock[index] > 2304) throw new Error("Invalid capture inventory");
    }
  }
  const states: number[] = [];
  for (let dy = min[1]; dy <= max[1]; dy++)
    for (let dz = min[2]; dz <= max[2]; dz++)
      for (let dx = min[0]; dx <= max[0]; dx++) {
        const block = bot.blockAt(new Vec3(target[0] + dx, target[1] + dy, target[2] + dz));
        if (!block || !Number.isSafeInteger(block.stateId) || !registry.blocksByStateId[block.stateId])
          throw new Error("Capture contains unknown blocks");
        states.push(block.stateId);
      }
  return { schemaVersion: 1, protocol: "1.21.4", mode, start, eyeHeight, stock, states };
}

function validate(input: unknown): asserts input is NavigationCapture {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid capture");
  const value = input as Record<string, unknown>;
  if (Object.keys(value).sort().join(",") !== "eyeHeight,mode,protocol,schemaVersion,start,states,stock" ||
    value.schemaVersion !== 1 || value.protocol !== "1.21.4" ||
    (value.mode !== "dig" && value.mode !== "use") || !validPosition(value.start) ||
    typeof value.eyeHeight !== "number" || !Number.isFinite(value.eyeHeight) ||
    value.eyeHeight < 0 || value.eyeHeight > 3 ||
    !Array.isArray(value.stock) || value.stock.length !== stockNames.length ||
    !value.stock.every(count => Number.isSafeInteger(count) && count >= 0 && count <= 2304) ||
    !Array.isArray(value.states) || value.states.length !== size ||
    !value.states.every(id => Number.isSafeInteger(id) && id >= 0 && registry.blocksByStateId[id]))
    throw new Error("Invalid capture");
}

class Probe extends SurvivalActions {
  run(mode: "dig" | "use") { return this.reach([0, 0, 0], [0, 0, 0], mode); }
}

/** Offline path/visibility probe only: never drives a bot or performs a world action. */
export async function replayNavigation(input: unknown): Promise<{
  outcome: "visible" | "path-found" | "unreachable" | "sight";
  pathLength: number;
}> {
  validate(input);
  const world = new World(null).sync;
  const bot = Object.assign(new EventEmitter(), {
    registry, version: "1.21.4", entity: { position: new Vec3(...input.start), eyeHeight: input.eyeHeight, onGround: true },
    entities: {}, game: { gameMode: "survival", minY: -64 }, health: 20,
    inventory: { items: () => [] }, world, clearControlStates() {},
    blockAt(p: { x: number; y: number; z: number }) {
      const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
      if (x < min[0] || x > max[0] || y < min[1] || y > max[1] || z < min[2] || z > max[2]) return null;
      const id = input.states[((y - min[1]) * 17 + z - min[2]) * 17 + x - min[0]];
      const block = Block.fromStateId(id, 0);
      block.position = new Vec3(x, y, z);
      return block;
    },
    canSeeBlock(block: { position: typeof bot.entity.position }) {
      const eye = bot.entity.position.offset(0, bot.entity.eyeHeight, 0);
      const direction = block.position.offset(.5, .5, .5).minus(eye);
      const hit = world.raycast(eye, direction.normalize(), eye.distanceTo(block.position),
        (b: typeof block, iter: { intersect: (shapes: unknown, p: unknown) => unknown }) =>
          Boolean(iter.intersect((b as typeof block & { shapes: unknown }).shapes, b.position)) ||
          block.position.equals(b.position));
      return Boolean(hit && hit.position.equals(block.position));
    }
  });
  world.getBlock = bot.blockAt;
  pathfinder(bot);
  const finder = bot as unknown as Bot;
  let pathLength = 0;
  let attempted = false;
  const getPath = finder.pathfinder.getPathFromTo.bind(finder.pathfinder);
  finder.pathfinder.getPathFromTo = function* (...args) {
    for (const result of getPath(...args)) {
      if (result.result.status === "success") pathLength = result.result.path.length;
      yield result;
    }
  };
  finder.pathfinder.goto = async () => { attempted = true; throw new Error("Offline probe"); };
  try {
    await new Probe(finder, bounds, async () => true, () => true).run(input.mode);
    return { outcome: "visible", pathLength };
  } catch (error) {
    if (attempted) return { outcome: "path-found", pathLength };
    if (error instanceof SightUnavailable) return { outcome: "sight", pathLength };
    if (error instanceof Unreachable) return { outcome: "unreachable", pathLength };
    throw error;
  }
}
