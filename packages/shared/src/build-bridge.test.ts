import assert from "node:assert/strict";
import test from "node:test";
import {
  BuildApplyRequestSchema,
  BuildResultSchema,
  LivingBuildRequestSchema,
  validateBuildApplyRequest
} from "./build-bridge.js";
import { InMemoryBuildBridgeAdapter, RedisBridgeClient } from "./redis-bridge.js";

const request = {
  schemaVersion: 2 as const,
  requestId: "123e4567-e89b-42d3-a456-426614174000",
  deadline: new Date(Date.now() + 60_000).toISOString(),
  operation: "build.apply" as const,
  jobId: "223e4567-e89b-42d3-a456-426614174000",
  planHash: "a".repeat(64),
  world: "survival",
  origin: [-1, 64, -1] as [number, number, number],
  rotation: 90 as const,
  blocks: [
    { position: [0, 0, 0] as [number, number, number], state: "minecraft:stone" },
    { position: [2, 1, 1] as [number, number, number], state: "minecraft:oak_planks" }
  ]
};

const result = {
  schemaVersion: 2 as const,
  requestId: request.requestId,
  jobId: request.jobId,
  status: "completed" as const,
  appliedBlocks: 2,
  skippedBlocks: 0,
  snapshotRevision: "claims-v2-bounds-only",
  error: null
};

test("build apply schema and bounded rotated volume reject malformed or oversized plans", () => {
  assert.equal(BuildApplyRequestSchema.safeParse(request).success, true);
  assert.equal(validateBuildApplyRequest(request, 12).blocks.length, 2);
  assert.throws(() => validateBuildApplyRequest(request, 8), /volume/);
  assert.equal(BuildApplyRequestSchema.safeParse({
    ...request,
    blocks: [...request.blocks, request.blocks[0]]
  }).success, false);
  assert.equal(BuildApplyRequestSchema.safeParse({
    ...request,
    blocks: [{ position: [0, 0, 0], state: "minecraft:command_block" }]
  }).success, true);
  assert.equal(BuildResultSchema.safeParse({ ...result, snapshotRevision: null }).success, false);
  assert.equal(BuildResultSchema.safeParse({
    schemaVersion: 2,
    requestId: request.requestId,
    jobId: request.jobId,
    status: "error",
    appliedBlocks: 1,
    skippedBlocks: 0,
    snapshotRevision: "claims-v2-test",
    worldState: "partial",
    error: { code: "JOURNAL", message: "Completion could not be persisted" }
  }).success, true);
});

test("in-memory build bridge validates requests and binds the result to job and request IDs", async () => {
  const bridge = new InMemoryBuildBridgeAdapter({ handler: () => result });
  assert.deepEqual(await bridge.request(request), result);
  const mismatch = new InMemoryBuildBridgeAdapter({
    handler: () => ({ ...result, jobId: "323e4567-e89b-42d3-a456-426614174000" })
  });
  await assert.rejects(() => mismatch.request(request), /IDs do not match/);
});

test("Redis build RPC publishes under the existing private stream and returns its result", async () => {
  const commands: string[][] = [];
  const bridge = new RedisBridgeClient({
    clientFactory: () => ({
      isOpen: true,
      async connect() {},
      async sendCommand(command) {
        commands.push(command);
        if (command[0] === "XADD") return "1-0";
        return JSON.stringify({
          ...result,
          requestId: command[1]!.split(":").at(-1)
        });
      },
      async close() {}
    })
  });
  assert.deepEqual(await bridge.applyBuild(request), result);
  assert.ok(commands.some(([verb, key]) => verb === "XADD" && key === "festas:ai:rpc:requests"));
  assert.ok(commands.some(([verb, key]) => verb === "GET" && key === `festas:ai:rpc:reply:${request.requestId}`));
  const position = request.origin;
  const details = { schemaVersion:3,requestId:crypto.randomUUID(),jobId:request.jobId,deadline:request.deadline,
    operation:"build.apply",world:"survival",details:[
      { kind:"chronicle",position,title:"Valley",pages:["A market at the spring."] },
      { kind:"biome",position,biome:"meadow" }
    ] };
  assert.deepEqual(await bridge.applyBuild(details),{...result,requestId:details.requestId});
  for (const invalid of [
    {kind:"chronicle",position,title:"Book",pages:["/give @p"]},
    {kind:"resident",position,species:"creeper"},
    {kind:"biome",position,biome:"meadow",command:"say test"},
    {kind:"channel",position,fluid:"water",nbt:{}}
  ]) assert.throws(() => LivingBuildRequestSchema.parse({...details,details:[invalid]}));
  assert.throws(() => LivingBuildRequestSchema.parse({...details,blocks:request.blocks}));

  const undo = {
    schemaVersion: 2 as const,
    requestId: "423e4567-e89b-42d3-a456-426614174000",
    deadline: request.deadline,
    operation: "build.undo" as const,
    jobId: request.jobId
  };
  assert.deepEqual(await bridge.undoBuild(undo), { ...result, requestId: undo.requestId });
});
