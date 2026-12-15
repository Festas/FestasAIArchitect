import assert from "node:assert/strict";
import test from "node:test";
import {
  BridgeRequestError,
  ClaimCheckSchema,
  TerrainSnapshotSchema,
  VolumeSnapshotSchema,
  validateBridgeRequest,
  type BridgeRequest,
  type BridgeResponse
} from "./paper-bridge.js";
import { InMemoryBridgeAdapter, RedisBridgeClient } from "./redis-bridge.js";

const settlement = {
  world: "survival",
  minX: -16,
  maxX: 31,
  minY: 0,
  maxY: 127,
  minZ: -16,
  maxZ: 31
};

const request: BridgeRequest = {
  schemaVersion: 1,
  requestId: "123e4567-e89b-42d3-a456-426614174000",
  deadline: new Date(Date.now() + 60_000).toISOString(),
  operation: "terrain",
  bounds: { world: "survival", min: [-1, 60, -1], max: [0, 60, 0] }
};

test("request bounds include negative and edge coordinates but reject other worlds and outside coordinates", () => {
  assert.deepEqual(validateBridgeRequest(request, settlement, { maxBlocks: 65_536, maxChunks: 16 }), request);
  const exactMin = {
    ...request,
    bounds: { world: "survival", min: [-16, 0, -16] as [number, number, number], max: [-16, 0, -16] as [number, number, number] }
  };
  const exactMax = {
    ...request,
    bounds: { world: "survival", min: [31, 127, 31] as [number, number, number], max: [31, 127, 31] as [number, number, number] }
  };
  assert.deepEqual(validateBridgeRequest(exactMin, settlement, { maxBlocks: 65_536, maxChunks: 16 }), exactMin);
  assert.deepEqual(validateBridgeRequest(exactMax, settlement, { maxBlocks: 65_536, maxChunks: 16 }), exactMax);
  assert.throws(
    () => validateBridgeRequest({ ...request, bounds: { ...request.bounds, min: [-17, 60, -1] } }, settlement, { maxBlocks: 65_536, maxChunks: 16 }),
    (error: unknown) => error instanceof BridgeRequestError && error.code === "BOUNDS"
  );
  assert.throws(
    () => validateBridgeRequest({ ...request, bounds: { ...request.bounds, world: "lobby" } }, settlement, { maxBlocks: 65_536, maxChunks: 16 }),
    (error: unknown) => error instanceof BridgeRequestError && error.code === "BOUNDS"
  );
  assert.throws(
    () => validateBridgeRequest({ ...request, bounds: { ...request.bounds, min: [0, 0, 0], max: [16, 0, 0] } }, settlement, { maxBlocks: 65_536, maxChunks: 1 }),
    (error: unknown) => error instanceof BridgeRequestError && error.code === "LIMIT"
  );
});

test("terrain schema enforces complete unique columns and claim values", () => {
  const terrain = {
    schemaVersion: 1,
    snapshotId: "123e4567-e89b-42d3-a456-426614174000",
    capturedAt: "2026-12-15T08:00:00Z",
    bounds: { world: "survival", min: [0, 60, 0], max: [1, 60, 0] },
    claimRevision: "bounds-only-v1",
    columns: [
      { x: 0, z: 0, surfaceY: 60, biome: "minecraft:plains", waterY: null, slope: 0, claim: "allowed" },
      { x: 1, z: 0, surfaceY: 60, biome: "minecraft:plains", waterY: null, slope: 0, claim: "unknown" }
    ]
  };
  assert.equal(TerrainSnapshotSchema.safeParse(terrain).success, true);
  assert.equal(TerrainSnapshotSchema.safeParse({ ...terrain, columns: [terrain.columns[0], terrain.columns[0]] }).success, false);
  assert.equal(
    TerrainSnapshotSchema.safeParse({
      ...terrain,
      columns: [terrain.columns[0], { ...terrain.columns[1], surfaceY: 62, slope: 0 }]
    }).success,
    false
  );
  assert.equal(
    TerrainSnapshotSchema.safeParse({ ...terrain, columns: [terrain.columns[0], { ...terrain.columns[1], claim: "unclaimed" }] }).success,
    false
  );
});

test("volume and claim schemas enforce their wire contracts", () => {
  const volume = {
    schemaVersion: 1,
    snapshotId: "123e4567-e89b-42d3-a456-426614174000",
    capturedAt: "2026-12-15T08:00:00Z",
    bounds: { world: "survival", min: [0, 60, 0], max: [1, 60, 0] },
    claimRevision: "bounds-only-v1",
    palette: ["minecraft:stone", "minecraft:dirt"],
    indices: [0, 1]
  };
  assert.equal(VolumeSnapshotSchema.safeParse(volume).success, true);
  assert.equal(VolumeSnapshotSchema.safeParse({ ...volume, indices: [0] }).success, false);
  assert.equal(VolumeSnapshotSchema.safeParse({ ...volume, indices: [2, 1] }).success, false);
  assert.equal(ClaimCheckSchema.safeParse({
    schemaVersion: 1,
    world: "survival",
    position: [1, 60, 1],
    status: "unknown",
    revision: "unavailable"
  }).success, true);
  assert.equal(ClaimCheckSchema.safeParse({
    schemaVersion: 1,
    world: "survival",
    position: [1, 60, 1],
    status: "allowed"
  }).success, false);
});

test("in-memory bridge adapter validates response IDs and surfaces handler failures", async () => {
  const response: BridgeResponse = {
    schemaVersion: 1,
    requestId: request.requestId,
    status: "error",
    snapshotKey: null,
    error: { code: "UNLOADED", message: "A requested chunk is not loaded" }
  };
  const adapter = new InMemoryBridgeAdapter({ handler: () => response });
  assert.deepEqual(await adapter.request(request), response);
  const failed = new InMemoryBridgeAdapter({ handler: () => { throw new Error("transport failure"); } });
  await assert.rejects(() => failed.request(request), /transport failure/);
});

test("Redis bridge client publishes once, reconnects for the reply, and times out", async () => {
  const commands: string[][] = [];
  let factoryCalls = 0;
  const terrain = {
    schemaVersion: 1,
    snapshotId: request.requestId,
    capturedAt: new Date().toISOString(),
    bounds: { world: "survival", min: [0, 60, 0], max: [0, 60, 0] },
    claimRevision: "bounds-only-v1",
    columns: [{ x: 0, z: 0, surfaceY: 60, biome: "minecraft:plains", waterY: null, slope: 0, claim: "allowed" }]
  };
  const adapter = new RedisBridgeClient({
    clientFactory: () => {
      factoryCalls += 1;
      const currentAttempt = factoryCalls;
      return {
        isOpen: false,
        async connect() {
          this.isOpen = true;
        },
        async sendCommand(command) {
          commands.push(command);
          if (command[0] === "XADD") return "1-0";
          if (currentAttempt === 1) throw new Error("connection dropped");
          if (command[1]?.startsWith("festas:ai:snapshot:")) return JSON.stringify(terrain);
          return JSON.stringify({
            schemaVersion: 1,
            requestId: request.requestId,
            status: "ok",
            snapshotKey: `festas:ai:snapshot:${request.requestId}`,
            error: null
          });
        },
        async close() { this.isOpen = false; }
      };
    },
    reconnectAttempts: 2,
    sleep: async () => undefined
  });
  const result = await adapter.request(request);
  assert.equal(result.status, "ok");
  assert.deepEqual(await adapter.getSnapshot(result.snapshotKey!, TerrainSnapshotSchema), terrain);
  assert.equal(commands.filter(([command]) => command === "XADD").length, 1);
  assert.ok(commands.some(([command, key]) => command === "GET" && key === `festas:ai:rpc:reply:${request.requestId}`));

  let now = 0;
  const timedOut = new RedisBridgeClient({
    clientFactory: () => ({
      isOpen: true,
      async connect() {},
      async sendCommand(command) {
        if (command[0] === "XADD") return "2-0";
        return null;
      },
      async close() {}
    }),
    timeoutMs: 2,
    pollIntervalMs: 1,
    reconnectAttempts: 1,
    now: () => now,
    sleep: async (milliseconds) => { now += milliseconds; }
  });
  await assert.rejects(() => timedOut.request(request), /Timed out/);
});
