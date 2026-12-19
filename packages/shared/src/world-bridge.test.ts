import assert from "node:assert/strict";
import test from "node:test";
import { RedisBridgeClient, RedisBridgeError, type RedisCommandClient } from "./redis-bridge.js";
import {
  WORLD_MACRO_CELL,
  WORLD_NO_WATER,
  WORLD_REGION_CELLS,
  WorldRequestSchema,
  WorldResultSchema
} from "./world-bridge.js";

const requestId = "123e4567-e89b-42d3-a456-426614174000";
const envelope = {
  schemaVersion: 1 as const,
  requestId,
  deadline: new Date(Date.now() + 60_000).toISOString(),
  world: "world"
};

const requests = {
  index: { ...envelope, operation: "world.index" as const },
  macro: { ...envelope, operation: "world.macro" as const, rx: -3, rz: 2 },
  columns: { ...envelope, operation: "world.columns" as const, minX: -64, minZ: -64, maxX: 63, maxZ: 63, step: 1 as const },
  pregen: { ...envelope, operation: "world.pregen" as const, x: 100, z: -200, radius: 512 }
};

const filled = (value: number, length: number) => Array.from({ length }, () => value);
const okHeader = (operation: string) => ({ schemaVersion: 1, requestId, status: "ok", operation, world: "world" });

const indexReply = {
  ...okHeader("world.index"),
  regions: [[0, 0, 1_700_000_000, 20_480], [-1, 0, 1_700_000_100, 9]],
  source: "files",
  spawn: [10, -20],
  border: 1_000,
  chunky: true
};

/** Cells 0 and 1 are not generated and not reached; the other 254 are sampled. */
function macroReply(overrides: Record<string, unknown> = {}) {
  return {
    ...okHeader("world.macro"),
    cell: WORLD_MACRO_CELL,
    n: WORLD_REGION_CELLS,
    palette: ["minecraft:plains", "minecraft:forest"],
    gen: [0, 2, ...filled(1, 254)],
    ground: [0, 0, ...filled(71, 254)],
    wet: [0, 0, ...filled(25, 254)],
    depth: [0, 0, ...filled(3, 254)],
    rough: [0, 0, ...filled(12, 254)],
    tree: [0, 0, ...filled(40, 254)],
    built: [0, 0, ...filled(0, 254)],
    biome: [0, 0, ...filled(1, 254)],
    claim: [0, 0, ...filled(2, 254)],
    ...overrides
  };
}

/** Three columns by two rows at step 4; the first column is unknown. */
function columnsReply(overrides: Record<string, unknown> = {}) {
  return {
    ...okHeader("world.columns"),
    minX: -4,
    minZ: 8,
    width: 3,
    depth: 2,
    step: 4,
    palette: ["minecraft:plains"],
    ground: [0, 64, 70, 63, 63, 80],
    water: [WORLD_NO_WATER, WORLD_NO_WATER, WORLD_NO_WATER, 65, 65, WORLD_NO_WATER],
    biome: [0, 0, 0, 0, 0, 0],
    canopy: [0, 0, 6, 0, 0, 0],
    known: [0, 1, 1, 1, 1, 1],
    ...overrides
  };
}

const pregenReply = { ...okHeader("world.pregen"), x: 100, z: -200, radius: 512, started: true };
const errorReply = {
  schemaVersion: 1,
  requestId,
  status: "error",
  operation: "world.unknown",
  error: { code: "BOUNDS", message: "Requested world is not the configured world" }
};

function accepts(schema: { safeParse(input: unknown): { success: boolean } }, input: unknown, label: string) {
  assert.equal(schema.safeParse(input).success, true, `${label} should be accepted`);
}

function rejects(schema: { safeParse(input: unknown): { success: boolean } }, input: unknown, label: string) {
  assert.equal(schema.safeParse(input).success, false, `${label} should be rejected`);
}

test("world requests accept the contract shapes and nothing else", () => {
  for (const [name, request] of Object.entries(requests)) accepts(WorldRequestSchema, request, name);

  rejects(WorldRequestSchema, { ...requests.index, extra: true }, "unknown field");
  rejects(WorldRequestSchema, { ...requests.index, schemaVersion: 2 }, "schema version 2");
  rejects(WorldRequestSchema, { ...requests.index, requestId: requestId.toUpperCase() }, "upper-case request id");
  rejects(WorldRequestSchema, { ...requests.index, deadline: "tomorrow" }, "free-text deadline");
  rejects(WorldRequestSchema, { ...requests.index, world: "" }, "empty world");
  rejects(WorldRequestSchema, { ...requests.index, operation: "world.nope" }, "unknown operation");
  rejects(WorldRequestSchema, { ...requests.index, operation: "atlas.publish" }, "another request family");
  rejects(WorldRequestSchema, { ...requests.index, rx: 0 }, "macro field on an index request");

  rejects(WorldRequestSchema, { ...requests.macro, rz: undefined }, "missing rz");
  rejects(WorldRequestSchema, { ...requests.macro, rx: 0.5 }, "fractional rx");
  rejects(WorldRequestSchema, { ...requests.macro, rx: "0" }, "text rx");
  rejects(WorldRequestSchema, { ...requests.macro, rx: 58_595 }, "region beyond the world");
  accepts(WorldRequestSchema, { ...requests.macro, rx: -58_594, rz: 58_594 }, "outermost regions");

  rejects(WorldRequestSchema, { ...requests.pregen, radius: 63 }, "radius 63");
  accepts(WorldRequestSchema, { ...requests.pregen, radius: 64 }, "radius 64");
  accepts(WorldRequestSchema, { ...requests.pregen, radius: 2_048 }, "radius 2048");
  rejects(WorldRequestSchema, { ...requests.pregen, radius: 2_049 }, "radius 2049");
  rejects(WorldRequestSchema, { ...requests.pregen, radius: 100.5 }, "fractional radius");
  rejects(WorldRequestSchema, { ...requests.pregen, x: 30_000_001 }, "centre beyond the world");
  rejects(WorldRequestSchema, { ...requests.pregen, z: null }, "null centre");
});

test("column windows follow the Paper side limits on columns, span and chunks", () => {
  const window = (minX: number, minZ: number, maxX: number, maxZ: number, step: number) =>
    ({ ...requests.columns, minX, minZ, maxX, maxZ, step });

  accepts(WorldRequestSchema, window(-64, -64, 63, 63, 1), "128 x 128 columns");
  rejects(WorldRequestSchema, window(0, 0, 127, 128, 1), "16512 columns");
  accepts(WorldRequestSchema, window(0, 0, 1_023, 0, 1), "a 1024 block strip");
  rejects(WorldRequestSchema, window(0, 0, 1_024, 0, 1), "a 1025 block span");
  rejects(WorldRequestSchema, window(0, 0, 0, 1_024, 2), "a 1025 block depth");
  accepts(WorldRequestSchema, window(0, 0, 255, 255, 4), "16 x 16 aligned chunks at step 4");
  accepts(WorldRequestSchema, window(-128, -128, 127, 127, 2), "256 aligned chunks");
  rejects(WorldRequestSchema, window(-120, -128, 133, 127, 2), "272 chunks");
  rejects(WorldRequestSchema, window(0, 0, 1_023, 1_023, 8), "4096 chunks");
  rejects(WorldRequestSchema, window(0, 0, 31, 31, 3), "step 3");
  rejects(WorldRequestSchema, window(0, 0, 31, 31, 16), "step 16");
  rejects(WorldRequestSchema, window(5, 0, 4, 0, 1), "inverted x");
  rejects(WorldRequestSchema, window(0, 5, 0, 4, 1), "inverted z");
  rejects(WorldRequestSchema, window(0.5, 0, 31, 31, 1), "fractional minX");
  rejects(WorldRequestSchema, window(29_999_999, 0, 30_000_001, 3, 1), "beyond the world");
  accepts(WorldRequestSchema, window(-30_000_000, -30_000_000, -29_999_969, -29_999_969, 1), "the far corner");
});

test("world results accept the contract shapes", () => {
  accepts(WorldResultSchema, indexReply, "index");
  accepts(WorldResultSchema, { ...indexReply, regions: [], source: "probe" }, "index without regions");
  accepts(WorldResultSchema, macroReply(), "macro");
  accepts(WorldResultSchema, macroReply({
    palette: [], gen: filled(0, 256), ground: filled(0, 256), wet: filled(0, 256), depth: filled(0, 256),
    rough: filled(0, 256), tree: filled(0, 256), built: filled(0, 256), biome: filled(0, 256), claim: filled(0, 256)
  }), "macro without any generated chunk");
  accepts(WorldResultSchema, columnsReply(), "columns");
  accepts(WorldResultSchema, pregenReply, "pregen");
  accepts(WorldResultSchema, errorReply, "error");
  for (const code of ["BOUNDS", "LIMIT", "TIMEOUT", "UNLOADED", "PAUSED", "INTERNAL"]) {
    accepts(WorldResultSchema, { ...errorReply, operation: "world.macro", error: { code, message: "x" } }, `error ${code}`);
  }

  const parsed = WorldResultSchema.parse(macroReply());
  assert.equal(parsed.status, "ok");
  if (parsed.status === "ok" && parsed.operation === "world.macro") assert.equal(parsed.gen.length, 256);
});

test("world results reject malformed or inconsistent replies", () => {
  rejects(WorldResultSchema, { ...indexReply, extra: 1 }, "unknown field");
  rejects(WorldResultSchema, { ...indexReply, operation: "world.nope" }, "unknown operation");
  rejects(WorldResultSchema, { ...indexReply, schemaVersion: 2 }, "schema version 2");
  rejects(WorldResultSchema, { ...indexReply, requestId: "nope" }, "bad request id");
  rejects(WorldResultSchema, { ...indexReply, status: "pending" }, "unknown status");
  rejects(WorldResultSchema, { ...indexReply, source: "cache" }, "unknown source");
  rejects(WorldResultSchema, { ...indexReply, border: -1 }, "negative border");
  rejects(WorldResultSchema, { ...indexReply, chunky: "yes" }, "text flag");
  rejects(WorldResultSchema, { ...indexReply, regions: [[0, 0, 5]] }, "short region entry");
  rejects(WorldResultSchema, { ...indexReply, regions: [[0, 0, -1, 4]] }, "negative mtime");
  rejects(WorldResultSchema, { ...indexReply, regions: [[0, 0, 1, 4], [0, 0, 2, 4]] }, "duplicate region");
  rejects(WorldResultSchema, { ...indexReply, regions: filled(0, 4_097).map((_, index) => [index, 0, 1, 9]) }, "too many regions");
  rejects(WorldResultSchema, { ...indexReply, spawn: [1] }, "short spawn");

  rejects(WorldResultSchema, macroReply({ cell: 16 }), "cell size");
  rejects(WorldResultSchema, macroReply({ n: 8 }), "grid size");
  for (const key of ["gen", "ground", "wet", "depth", "rough", "tree", "built", "biome", "claim"]) {
    rejects(WorldResultSchema, macroReply({ [key]: filled(1, 255) }), `${key} with 255 entries`);
    rejects(WorldResultSchema, macroReply({ [key]: filled(1, 257) }), `${key} with 257 entries`);
  }
  rejects(WorldResultSchema, macroReply({ gen: [0, 3, ...filled(1, 254)] }), "gen 3");
  rejects(WorldResultSchema, macroReply({ wet: [0, 0, 101, ...filled(25, 253)] }), "wet above 100");
  rejects(WorldResultSchema, macroReply({ tree: [0, 0, 101, ...filled(40, 253)] }), "tree above 100");
  rejects(WorldResultSchema, macroReply({ built: [0, 0, -1, ...filled(0, 253)] }), "negative built");
  rejects(WorldResultSchema, macroReply({ depth: [0, 0, 256, ...filled(3, 253)] }), "depth above 255");
  rejects(WorldResultSchema, macroReply({ rough: [0, 0, 256, ...filled(12, 253)] }), "rough above 255");
  rejects(WorldResultSchema, macroReply({ claim: [0, 0, 3, ...filled(2, 253)] }), "claim 3");
  rejects(WorldResultSchema, macroReply({ ground: [0, 0, 5_000, ...filled(71, 253)] }), "ground beyond any world height");
  rejects(WorldResultSchema, macroReply({ biome: [0, 0, 2, ...filled(1, 253)] }), "biome index outside the palette");
  rejects(WorldResultSchema, macroReply({ palette: ["minecraft:plains", "minecraft:plains"] }), "duplicate palette entry");
  rejects(WorldResultSchema, macroReply({ palette: ["Plains", "minecraft:forest"] }), "malformed biome key");
  rejects(WorldResultSchema, macroReply({ ground: [5, 0, ...filled(71, 254)] }), "data on an ungenerated cell");
  rejects(WorldResultSchema, macroReply({ claim: [0, 1, ...filled(2, 254)] }), "data on an unreached cell");

  rejects(WorldResultSchema, columnsReply({ width: 4 }), "width that does not match the arrays");
  rejects(WorldResultSchema, columnsReply({ depth: 3 }), "depth that does not match the arrays");
  rejects(WorldResultSchema, columnsReply({ ground: [0, 64, 70, 63, 63] }), "short ground");
  rejects(WorldResultSchema, columnsReply({ known: [0, 1, 1, 1, 1] }), "short known");
  rejects(WorldResultSchema, columnsReply({ step: 3 }), "step 3");
  rejects(WorldResultSchema, columnsReply({ known: [0, 1, 1, 1, 1, 2] }), "known 2");
  rejects(WorldResultSchema, columnsReply({ canopy: [0, 0, 256, 0, 0, 0] }), "canopy above 255");
  rejects(WorldResultSchema, columnsReply({ water: [WORLD_NO_WATER, WORLD_NO_WATER, -32_767, 65, 65, WORLD_NO_WATER] }),
    "water between the sentinel and any height");
  rejects(WorldResultSchema, columnsReply({ biome: [0, 0, 1, 0, 0, 0] }), "biome index outside the palette");
  rejects(WorldResultSchema, columnsReply({ ground: [64, 64, 70, 63, 63, 80] }), "ground on an unknown column");
  rejects(WorldResultSchema, columnsReply({ water: [65, WORLD_NO_WATER, WORLD_NO_WATER, 65, 65, WORLD_NO_WATER] }),
    "water on an unknown column");
  rejects(WorldResultSchema, columnsReply({ palette: ["minecraft:plains", "minecraft:plains"] }), "duplicate palette entry");
  rejects(WorldResultSchema, columnsReply({
    width: 129, depth: 129, ground: filled(1, 16_641), water: filled(WORLD_NO_WATER, 16_641),
    biome: filled(0, 16_641), canopy: filled(0, 16_641), known: filled(1, 16_641)
  }), "more than 16384 columns");

  rejects(WorldResultSchema, { ...pregenReply, started: false }, "pregen that did not start");
  rejects(WorldResultSchema, { ...pregenReply, radius: 32 }, "pregen radius below the minimum");
  rejects(WorldResultSchema, { ...errorReply, error: { code: "NOPE", message: "x" } }, "unknown error code");
  rejects(WorldResultSchema, { ...errorReply, error: { code: "LIMIT", message: "x".repeat(201) } }, "long error message");
  rejects(WorldResultSchema, { ...errorReply, operation: "atlas.publish" }, "error of another family");
  rejects(WorldResultSchema, { ...errorReply, payload: 1 }, "error with a payload");
});

test("the largest columns reply stays well below the byte limits", () => {
  const size = 128 * 128;
  const reply = columnsReply({
    minX: -64,
    minZ: -64,
    width: 128,
    depth: 128,
    step: 1,
    ground: filled(-2_048, size),
    water: filled(-2_048, size),
    biome: filled(0, size),
    canopy: filled(255, size),
    known: filled(1, size)
  });
  accepts(WorldResultSchema, reply, "a full window");
  assert.ok(Buffer.byteLength(JSON.stringify(reply)) < 900_000);
});

interface FakeServer {
  commands: string[][];
  factoryCalls: () => number;
  client: () => RedisCommandClient;
}

/** Answers every GET with the document the handler returns for the request id found in the reply key. */
function fakeServer(reply: (id: string) => string | null): FakeServer {
  const commands: string[][] = [];
  let calls = 0;
  return {
    commands,
    factoryCalls: () => calls,
    client: () => {
      calls += 1;
      return {
        isOpen: true,
        async connect() {},
        async close() {},
        async sendCommand(command: string[]) {
          commands.push(command);
          if (command[0] === "XADD") return "1-0";
          return reply(command[1]!.split(":").at(-1)!);
        }
      };
    }
  };
}

test("worldQuery publishes on the request stream and binds the reply to its request", async () => {
  const server = fakeServer((id) => JSON.stringify({ ...macroReply(), requestId: id }));
  const bridge = new RedisBridgeClient({ clientFactory: server.client });
  const result = await bridge.worldQuery(requests.macro);
  assert.equal(result.status, "ok");
  assert.equal(result.operation, "world.macro");
  if (result.status === "ok" && result.operation === "world.macro") assert.equal(result.palette[1], "minecraft:forest");

  const added = server.commands.find(([verb]) => verb === "XADD")!;
  assert.equal(added[1], "festas:ai:rpc:requests");
  assert.equal(added[3], "payload");
  assert.deepEqual(JSON.parse(added[4]!), requests.macro);
  assert.equal(server.commands.filter(([verb]) => verb === "XADD").length, 1);
  assert.ok(server.commands.some(([verb, key]) => verb === "GET" && key === `festas:ai:rpc:reply:${requestId}`));

  for (const [reply, operation] of [[indexReply, "world.index"], [columnsReply(), "world.columns"], [pregenReply, "world.pregen"]] as const) {
    const other = new RedisBridgeClient({
      clientFactory: fakeServer((id) => JSON.stringify({ ...reply, requestId: id })).client
    });
    const request = Object.values(requests).find((candidate) => candidate.operation === operation)!;
    assert.equal((await other.worldQuery(request)).operation, operation);
  }
});

test("worldQuery hands world errors to the caller and refuses everything suspicious", async () => {
  const failing = new RedisBridgeClient({
    clientFactory: fakeServer((id) => JSON.stringify({ ...errorReply, requestId: id, operation: "world.macro" })).client
  });
  const failure = await failing.worldQuery(requests.macro);
  assert.equal(failure.status, "error");
  if (failure.status === "error") assert.equal(failure.error.code, "BOUNDS");

  const forged = new RedisBridgeClient({
    clientFactory: fakeServer(() => JSON.stringify({ ...macroReply(), requestId: "223e4567-e89b-42d3-a456-426614174000" })).client
  });
  await assert.rejects(() => forged.worldQuery(requests.macro), /does not match/);

  const oversized = new RedisBridgeClient({ clientFactory: fakeServer(() => "x".repeat(1_500_001)).client });
  await assert.rejects(() => oversized.worldQuery(requests.macro), /byte limit/);

  const malformed = new RedisBridgeClient({ clientFactory: fakeServer(() => "{").client });
  await assert.rejects(() => malformed.worldQuery(requests.macro), /schema validation/);
  const inconsistent = new RedisBridgeClient({
    clientFactory: fakeServer((id) => JSON.stringify({ ...macroReply({ biome: filled(9, 256) }), requestId: id })).client
  });
  await assert.rejects(() => inconsistent.worldQuery(requests.macro), /schema validation/);

  const untouched = fakeServer(() => null);
  const strict = new RedisBridgeClient({ clientFactory: untouched.client });
  await assert.rejects(() => strict.worldQuery({ ...requests.macro, rx: 1.5 }));
  await assert.rejects(() => strict.worldQuery({ ...requests.pregen, radius: 5_000 }));
  await assert.rejects(() => strict.worldQuery({ ...requests.index, operation: "atlas.publish" }));
  await assert.rejects(
    () => strict.worldQuery({ ...requests.index, deadline: new Date(Date.now() - 1_000).toISOString() }),
    (error) => error instanceof RedisBridgeError && error.code === "TIMEOUT"
  );
  assert.equal(untouched.factoryCalls(), 0);
});

test("worldQuery gives up when the server never answers", async () => {
  let clock = 0;
  const silent = fakeServer(() => null);
  const bridge = new RedisBridgeClient({
    clientFactory: silent.client,
    now: () => clock,
    sleep: async (milliseconds) => { clock += milliseconds; }
  });
  await assert.rejects(
    () => bridge.worldQuery(requests.index),
    (error) => error instanceof RedisBridgeError && error.code === "TIMEOUT"
  );
  assert.ok(clock >= 14_000 && clock <= 14_050, `waited ${clock} ms`);
  assert.equal(silent.commands.filter(([verb]) => verb === "XADD").length, 1);
});

test("worldQuery republishes nothing when a reconnect is needed", async () => {
  const commands: string[][] = [];
  let calls = 0;
  const bridge = new RedisBridgeClient({
    clientFactory: () => {
      calls += 1;
      const attempt = calls;
      return {
        isOpen: false,
        async connect() { this.isOpen = true; },
        async sendCommand(command: string[]) {
          commands.push(command);
          if (command[0] === "XADD") return "1-0";
          if (attempt === 1) throw new Error("connection dropped");
          return JSON.stringify({ ...pregenReply, requestId });
        },
        async close() { this.isOpen = false; }
      };
    },
    reconnectAttempts: 2,
    sleep: async () => undefined
  });
  assert.equal((await bridge.worldQuery(requests.pregen)).status, "ok");
  assert.equal(calls, 2);
  assert.equal(commands.filter(([verb]) => verb === "XADD").length, 1);
});
