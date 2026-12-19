import test from "node:test";
import assert from "node:assert/strict";
import { Heightfield } from "@festas/masterplan";
import { WORLD_NO_WATER, WorldRequestSchema, WorldResultSchema, type WorldRequest, type WorldResult } from "@festas/shared";
import { bridgeSurvey, WorldQueryError } from "./giga/survey.js";

/** A server that answers world.columns for a flat plain with a lake in the corner and nothing generated west of x = 0. */
function server(overrides: { fail?: (request: WorldRequest, call: number) => WorldResult | undefined } = {}) {
  const requests: WorldRequest[] = [];
  const query = async (input: unknown): Promise<WorldResult> => {
    const request = WorldRequestSchema.parse(input);
    requests.push(request);
    const forced = overrides.fail?.(request, requests.length);
    if (forced) return forced;
    const base = { schemaVersion: 1 as const, requestId: request.requestId, status: "ok" as const, world: request.world };
    switch (request.operation) {
      case "world.index":
        return WorldResultSchema.parse({ ...base, operation: "world.index", regions: [[0, 0, 1700000000, 900], [1, 0, 1700000100, 300]], source: "files", spawn: [0, 0], border: 29999984, chunky: true });
      case "world.macro": {
        const n = 256;
        return WorldResultSchema.parse({ ...base, operation: "world.macro", cell: 32, n: 16, palette: ["minecraft:plains"], gen: Array(n).fill(1), ground: Array(n).fill(70), wet: Array(n).fill(0), depth: Array(n).fill(0), rough: Array(n).fill(2), tree: Array(n).fill(5), built: Array(n).fill(0), biome: Array(n).fill(0), claim: Array(n).fill(0) });
      }
      case "world.columns": {
        const width = Math.floor((request.maxX - request.minX) / request.step) + 1, depth = Math.floor((request.maxZ - request.minZ) / request.step) + 1;
        const size = width * depth;
        const ground = new Array<number>(size).fill(0), water = new Array<number>(size).fill(WORLD_NO_WATER), biome = new Array<number>(size).fill(0), canopy = new Array<number>(size).fill(0), known = new Array<number>(size).fill(0);
        for (let j = 0; j < depth; j++) for (let i = 0; i < width; i++) {
          const x = request.minX + i * request.step, k = j * width + i;
          if (x < 0) continue;
          known[k] = 1; ground[k] = 64 + (x % 7); canopy[k] = x % 5 === 0 ? 4 : 0; biome[k] = x % 3 === 0 ? 1 : 0;
          if (x > 300) { water[k] = 62; ground[k] = 50; }
        }
        return WorldResultSchema.parse({ ...base, operation: "world.columns", minX: request.minX, minZ: request.minZ, width, depth, step: request.step, palette: ["minecraft:plains", "minecraft:forest"], ground, water, biome, canopy, known });
      }
      case "world.pregen":
        return WorldResultSchema.parse({ ...base, operation: "world.pregen", x: request.x, z: request.z, radius: request.radius, started: true });
    }
  };
  return { requests, query };
}

function failure(request: WorldRequest, code: "BOUNDS" | "LIMIT" | "TIMEOUT" | "UNLOADED" | "PAUSED" | "INTERNAL"): WorldResult {
  return WorldResultSchema.parse({ schemaVersion: 1, requestId: request.requestId, status: "error", operation: request.operation, error: { code, message: `${code} for the test` } });
}

const fast = (query: (input: unknown) => Promise<WorldResult>) => bridgeSurvey({ world: "world", query, gapMs: 0, sleep: async () => undefined });

test("a large area is read in windows the bridge accepts and every column lands in the heightfield", async () => {
  for (const step of [1, 2, 4, 8] as const) {
    const world = server();
    const survey = fast(world.query);
    const hf = new Heightfield(-37, -11, 541, 541);
    const seen = await survey.columns(hf, hf.bounds, step);
    // The server validates every request against the shared schema (caps on columns, span and chunks) before it answers.
    assert.ok(world.requests.length >= 4, `step ${step}: the area needs several windows`);
    assert.ok(seen.measured > 0 && seen.missing > 0, `step ${step}: the ungenerated west is counted as missing`);
    assert.equal(hf.isKnown(100, 100), true, `step ${step}: generated block`);
    assert.equal(hf.isKnown(-30, 100), false, `step ${step}: ungenerated block`);
    assert.equal(hf.isKnown(500, -5), true, `step ${step}: far corner`);
  }
});

test("a sample covers step x step blocks and carries ground, water, biome and canopy", async () => {
  const world = server();
  const hf = new Heightfield(296, 0, 16, 8);
  await fast(world.query).columns(hf, hf.bounds, 4);
  assert.equal(hf.groundAt(296, 0), 64 + (296 % 7));
  assert.equal(hf.groundAt(299, 3), 64 + (296 % 7), "the whole 4 x 4 patch shares the sample");
  assert.equal(hf.waterAt(296, 0), undefined);
  assert.equal(hf.waterAt(304, 0), 62);
  assert.equal(hf.groundAt(304, 0), 50);
  assert.equal(hf.depthAt(304, 0), 62 - 50 + 1);
  assert.equal(hf.biomeAt(296, 0), "minecraft:plains");
  assert.equal(hf.biomeAt(300, 0), "minecraft:forest");
  assert.equal(hf.canopyAt(300, 0), 4);
});

test("windows stay inside the limits of the world.columns contract", async () => {
  const world = server();
  const hf = new Heightfield(1000, 1000, 700, 700);
  await fast(world.query).columns(hf, hf.bounds, 1);
  const columns = world.requests.filter(r => r.operation === "world.columns");
  assert.equal(columns.length, 36, "700 x 700 blocks at step 1 take 6 x 6 windows of at most 128 blocks");
  for (const r of columns) assert.ok(r.maxX - r.minX + 1 <= 128 && r.maxZ - r.minZ + 1 <= 128);
});

test("requests are spaced by the configured gap and a LIMIT answer is retried after a pause", async () => {
  const slept: number[] = [];
  let clock = 1_000;
  const world = server({ fail: (request, call) => request.operation === "world.columns" && call === 1 ? failure(request, "LIMIT") : undefined });
  const survey = bridgeSurvey({ world: "world", query: world.query, now: () => clock, sleep: async ms => { slept.push(ms); clock += ms; }, gapMs: 1_100 });
  const hf = new Heightfield(0, 0, 64, 64);
  const seen = await survey.columns(hf, hf.bounds, 4);
  assert.equal(world.requests.length, 2, "the refused window was asked for again");
  assert.ok(slept.includes(4_000), "the first retry waits 4 s");
  assert.equal(seen.measured, 16 * 16);
  assert.equal(seen.missing, 0);
  await survey.index();
  assert.ok(slept.some(ms => ms > 0 && ms <= 1_100), "consecutive requests keep the gap");
});

test("concurrent callers still keep the gap between requests", async () => {
  let clock = 0;
  const starts: number[] = [];
  const world = server();
  const query = async (input: unknown) => { starts.push(clock); return world.query(input); };
  const survey = bridgeSurvey({ world: "world", query, now: () => clock, sleep: async ms => { clock += ms; }, gapMs: 1_000 });
  await Promise.all([survey.macro(0, 0), survey.macro(1, 0), survey.macro(0, 1)]);
  assert.deepEqual(starts, [0, 1_000, 2_000]);
});

test("a window outside the world border counts as missing, other errors are thrown", async () => {
  const outside = server({ fail: request => request.operation === "world.columns" ? failure(request, "BOUNDS") : undefined });
  const hf = new Heightfield(0, 0, 40, 40);
  const seen = await fast(outside.query).columns(hf, hf.bounds, 4);
  assert.deepEqual(seen, { measured: 0, missing: 100 });

  const down = server({ fail: request => failure(request, "PAUSED") });
  await assert.rejects(() => fast(down.query).columns(hf, hf.bounds, 4), (error: unknown) => error instanceof WorldQueryError && error.code === "PAUSED");
  const broken = async () => { throw Object.assign(new Error("Redis world bridge connection failed"), { code: "INTERNAL" }); };
  await assert.rejects(() => fast(broken).index(), (error: unknown) => error instanceof WorldQueryError && error.code === "INTERNAL");
});

test("the index lists the regions with their file times and a probed index expires hourly", async () => {
  const survey = fast(server().query);
  const index = await survey.index();
  assert.deepEqual(index.regions, [{ rx: 0, rz: 0, stamp: 1700000000, kib: 900 }, { rx: 1, rz: 0, stamp: 1700000100, kib: 300 }]);
  assert.deepEqual(index.spawn, [0, 0]);
  assert.equal(index.chunky, true);

  const probed = server({ fail: request => request.operation === "world.index"
    ? WorldResultSchema.parse({ schemaVersion: 1, requestId: request.requestId, status: "ok", operation: "world.index", world: "world", regions: [[0, 0, 0, 0]], source: "probe", spawn: [0, 0], border: 0, chunky: false }) : undefined });
  const at = (ms: number) => bridgeSurvey({ world: "world", query: probed.query, now: () => ms, sleep: async () => undefined, gapMs: 0 });
  const first = (await at(3_600_000 * 5).index()).regions[0]!.stamp, same = (await at(3_600_000 * 5 + 1_000).index()).regions[0]!.stamp, later = (await at(3_600_000 * 6).index()).regions[0]!.stamp;
  assert.equal(first, same);
  assert.notEqual(first, later);
});

test("a region comes back with its palette and cell arrays", async () => {
  const region = await fast(server().query).macro(3, -2);
  assert.equal(region.rx, 3);
  assert.equal(region.rz, -2);
  assert.deepEqual(region.palette, ["minecraft:plains"]);
  assert.equal(region.gen.length, 256);
  assert.equal(region.ground[0], 70);
});

test("pre-generation reports acceptance, and every refusal carries a wait that fits its reason", async () => {
  const ok = await fast(server().query).pregen(1200.4, -800.6, 3000);
  assert.deepEqual({ accepted: ok.accepted, retry: ok.retryInSeconds }, { accepted: true, retry: 0 });
  const spy = server();
  await fast(spy.query).pregen(1200.4, -800.6, 10);
  assert.deepEqual(spy.requests.map(r => r.operation === "world.pregen" ? [r.x, r.z, r.radius] : []), [[1200, -801, 64]], "coordinates are rounded and the radius clamped to what the bridge accepts");

  for (const [code, seconds] of [["LIMIT", 130], ["PAUSED", 120], ["UNLOADED", 900], ["BOUNDS", 3600]] as const) {
    const refused = await fast(server({ fail: request => failure(request, code) }).query).pregen(0, 0, 500);
    assert.equal(refused.accepted, false);
    assert.equal(refused.retryInSeconds, seconds, code);
  }
  const lost = await fast(async () => { throw new Error("socket closed"); }).pregen(0, 0, 500);
  assert.equal(lost.accepted, false);
  assert.ok(lost.retryInSeconds >= 60);
});

test("a reply that does not belong to the request is refused", async () => {
  const world = server();
  const wrong = async (input: unknown): Promise<WorldResult> => {
    const reply = await world.query(input);
    return reply.status === "ok" && reply.operation === "world.columns" ? { ...reply, minX: reply.minX + 4 } : reply;
  };
  const hf = new Heightfield(0, 0, 64, 64);
  await assert.rejects(() => fast(wrong).columns(hf, hf.bounds, 4), (error: unknown) => error instanceof WorldQueryError && /another window/.test(error.message));
});
