import assert from "node:assert/strict";
import { createServer } from "node:net";
import test from "node:test";
import {
  BuildResultSchema,
  BridgeRequestSchema,
  RedisBridgeError,
  validateBuildApplyRequest,
  type BridgeResponse,
  type BuildResult
} from "@festas/shared";
import {
  ARCHITECT_PLACED_MATERIALS,
  CELL_SIZE,
  cellOrigin,
  designCell,
  surveyCell,
  type CellSurvey
} from "./architect-city.js";
import { CityArchitect, bridgeErrorCategory, type ArchitectBridge, type ArchitectStore, type CellRecord } from "./architect-loop.js";
import { RespClient, parseReply } from "./architect-resp.js";

type World = Map<string, string>;

function flatWorld(groundY = 64): { world: World; get(x: number, y: number, z: number): string } {
  const world: World = new Map();
  const get = (x: number, y: number, z: number): string =>
    world.get(`${x},${y},${z}`) ?? (y < groundY ? "minecraft:dirt" : y === groundY ? "minecraft:grass_block" : "minecraft:air");
  return { world, get };
}

function survey(get: (x: number, y: number, z: number) => string, i: number, j: number, claim = "allowed"): CellSurvey {
  const [x0, z0] = cellOrigin(i, j);
  const minY = 54;
  const maxY = 93;
  const palette: string[] = [];
  const indices: number[] = [];
  for (let x = x0; x < x0 + CELL_SIZE; x += 1) {
    for (let z = z0; z < z0 + CELL_SIZE; z += 1) {
      for (let y = minY; y <= maxY; y += 1) {
        const material = get(x, y, z).replace(/\[.*$/, "");
        let index = palette.indexOf(material);
        if (index < 0) { palette.push(material); index = palette.length - 1; }
        indices.push(index);
      }
    }
  }
  const terrain = [];
  for (let x = x0; x < x0 + CELL_SIZE; x += 1) for (let z = z0; z < z0 + CELL_SIZE; z += 1) terrain.push({ x, z, claim });
  return surveyCell(x0, z0, terrain, { bounds: { min: [x0, minY, z0], max: [x0 + CELL_SIZE - 1, maxY, z0 + CELL_SIZE - 1] }, palette, indices });
}

const STATE = /^[a-z0-9_.-]+:[a-z0-9_./-]+(?:\[[a-z0-9_.,=-]+\])?$/;

test("house design on flat grass is complete, bounded and uses only the approved palette", () => {
  const { get } = flatWorld();
  for (const [i, j] of [[1, 0], [2, 3], [-4, 1], [5, -2]] as const) {
    const design = designCell(survey(get, i, j), { i, j, ring: 2, kind: "house" });
    assert.ok(!("reason" in design), "flat grass must be buildable");
    if ("reason" in design) return;
    assert.equal(design.kind, "house");
    const [x0, z0] = cellOrigin(i, j);
    const seen = new Set<string>();
    for (const placement of design.placements) {
      assert.match(placement.state, STATE);
      const material = placement.state.replace(/^minecraft:/, "").replace(/\[.*$/, "");
      assert.ok(material === "air" || ARCHITECT_PLACED_MATERIALS.includes(material), `unexpected ${material}`);
      assert.ok(placement.x >= x0 && placement.x < x0 + CELL_SIZE && placement.z >= z0 && placement.z < z0 + CELL_SIZE);
      const key = `${placement.x},${placement.y},${placement.z}`;
      assert.ok(!seen.has(key), "positions are unique");
      seen.add(key);
    }
    const states = design.placements.map(placement => placement.state);
    assert.ok(states.some(state => state.includes("_door[") && state.includes("half=lower")));
    assert.ok(states.some(state => state.includes("_door[") && state.includes("half=upper")));
    assert.ok(states.some(state => state.includes("_stairs[facing=south")), "front roof slope");
    assert.ok(states.some(state => state.includes("_stairs[facing=north")), "back roof slope");
    assert.ok(states.some(state => state.startsWith("minecraft:glass_pane")), "windows");
    assert.ok(states.some(state => state.startsWith("minecraft:lantern")), "lighting");
  }
});

test("design refuses player builds and claims, and degrades around water", () => {
  const base = flatWorld();
  const [x0, z0] = cellOrigin(1, 1);
  base.world.set(`${x0 + 10},65,${z0 + 10}`, "minecraft:oak_planks");
  assert.deepEqual(designCell(survey(base.get, 1, 1), { i: 1, j: 1, ring: 1, kind: "house" }), { reason: "artificial" });
  assert.deepEqual(designCell(survey(flatWorld().get, 1, 1, "protected"), { i: 1, j: 1, ring: 1, kind: "house" }), { reason: "claimed" });

  const wet = flatWorld();
  for (let x = x0 + 5; x < x0 + 15; x += 1) for (let z = z0 + 5; z < z0 + 15; z += 1) wet.world.set(`${x},64,${z}`, "minecraft:water");
  const design = designCell(survey(wet.get, 1, 1), { i: 1, j: 1, ring: 1, kind: "house" });
  assert.ok(!("reason" in design));
  if (!("reason" in design)) assert.equal(design.kind, "road");
});

function fakeBridge(get: (x: number, y: number, z: number) => string, world: World, options: { paused?: boolean } = {}) {
  const snapshots = new Map<string, unknown>();
  const applied: unknown[] = [];
  let counter = 0;
  const bridge: ArchitectBridge & { applied: unknown[]; paused: boolean } = {
    applied,
    paused: options.paused ?? false,
    async request(input: unknown): Promise<BridgeResponse> {
      const request = input as { requestId: string; operation: string; bounds: { min: number[]; max: number[] } };
      const [minX, minY, minZ] = request.bounds.min as [number, number, number];
      const [maxX, maxY, maxZ] = request.bounds.max as [number, number, number];
      const key = `festas:ai:snapshot:00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`;
      if (request.operation === "terrain") {
        const columns = [];
        for (let x = minX; x <= maxX; x += 1) for (let z = minZ; z <= maxZ; z += 1) {
          let surfaceY = minY;
          for (let y = maxY; y >= minY; y -= 1) if (get(x, y, z) !== "minecraft:air") { surfaceY = y; break; }
          columns.push({ x, z, surfaceY, claim: "allowed" });
        }
        snapshots.set(key, { columns });
      } else {
        const palette: string[] = [];
        const indices: number[] = [];
        for (let x = minX; x <= maxX; x += 1) for (let z = minZ; z <= maxZ; z += 1) for (let y = minY; y <= maxY; y += 1) {
          const material = get(x, y, z).replace(/\[.*$/, "");
          let index = palette.indexOf(material);
          if (index < 0) { palette.push(material); index = palette.length - 1; }
          indices.push(index);
        }
        snapshots.set(key, { bounds: request.bounds, palette, indices });
      }
      return { schemaVersion: 1, requestId: request.requestId, status: "ok", snapshotKey: key, error: null };
    },
    async getSnapshot<T>(snapshotKey: string): Promise<T> {
      return snapshots.get(snapshotKey) as T;
    },
    async applyBuild(input: unknown, maxVolume?: number): Promise<BuildResult> {
      const request = validateBuildApplyRequest(input, maxVolume);
      if (bridge.paused) {
        return BuildResultSchema.parse({ schemaVersion: 2, requestId: request.requestId, jobId: request.jobId, status: "error",
          appliedBlocks: 0, skippedBlocks: 0, snapshotRevision: null, worldState: "unchanged",
          error: { code: "PAUSED", message: "paused" } });
      }
      applied.push(request);
      for (const block of request.blocks) {
        world.set(`${request.origin[0] + block.position[0]},${request.origin[1] + block.position[1]},${request.origin[2] + block.position[2]}`, block.state);
      }
      return { schemaVersion: 2, requestId: request.requestId, jobId: request.jobId, status: "completed",
        appliedBlocks: request.blocks.length, skippedBlocks: 0, snapshotRevision: "rev", error: null };
    }
  };
  return bridge;
}

function memoryStore(): ArchitectStore & { cells: Map<string, CellRecord>; meta: Map<string, string> } {
  const cells = new Map<string, CellRecord>();
  const meta = new Map<string, string>();
  return {
    cells, meta,
    getMeta: key => meta.get(key),
    setMeta: (key, value) => { meta.set(key, value); },
    getCell: (i, j) => cells.get(`${i},${j}`),
    putCell: record => { cells.set(`${record.i},${record.j}`, record); },
    listCells: () => [...cells.values()]
  };
}

test("architect founds a plaza near the bot, then grows the city in spiral order and survives pauses", async () => {
  const { world, get } = flatWorld();
  const bridge = fakeBridge(get, world);
  const store = memoryStore();
  const announcements: string[] = [];
  const architect = new CityArchitect({
    world: "world", presenceWorld: "survival", zone: { minX: -256, maxX: 255, minZ: -256, maxZ: 255 },
    maxRadiusCells: 3, bridge, store, log: () => undefined, announce: message => announcements.push(message)
  });

  assert.equal(await architect.step(41, -3), "built");
  assert.equal(store.getMeta("center"), "1,0", "nearest cell next to, never under, the bot");
  assert.match(announcements[0]!, /Marktplatz/);
  assert.equal(await architect.step(41, -3), "built");
  const built = [...store.cells.values()].filter(cell => cell.state === "built" && !(cell.i === 1 && cell.j === 0));
  assert.equal(built.length, 1);
  assert.equal(Math.max(Math.abs(built[0]!.i - 1), Math.abs(built[0]!.j)), 1, "first ring comes first");

  bridge.paused = true;
  assert.equal(await architect.step(41, -3), "paused");
  assert.equal([...store.cells.values()].filter(cell => cell.state === "built").length, 2);
  bridge.paused = false;
  assert.equal(await architect.step(41, -3), "built");

  store.putCell({ i: 9, j: 9, state: "building", kind: "house", label: "x", attempts: 0, jobId: null, updatedAt: 0 });
  new CityArchitect({ world: "world", presenceWorld: "survival", zone: { minX: -256, maxX: 255, minZ: -256, maxZ: 255 },
    maxRadiusCells: 3, bridge, store, log: () => undefined });
  assert.equal(store.getCell(9, 9)?.state, "partial", "interrupted builds are never repeated blindly");
});

test("RESP parser and client authenticate and read bulk replies", async () => {
  assert.deepEqual(parseReply(Buffer.from("*2\r\n$3\r\nabc\r\n$-1\r\n"), 0), { value: ["abc", null], next: 18 });
  assert.equal(parseReply(Buffer.from("$5\r\nab"), 0), undefined);
  const received: string[] = [];
  const server = createServer(socket => {
    socket.on("data", data => {
      received.push(data.toString());
      const text = data.toString();
      if (text.includes("AUTH")) socket.write(text.includes("secret") ? "+OK\r\n" : "-WRONGPASS invalid\r\n");
      else if (text.includes("GET")) socket.write("$5\r\nhello\r\n");
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  try {
    const client = new RespClient({ host: "127.0.0.1", port, username: "ai_bot", password: "secret" });
    await client.connect();
    assert.equal(await client.sendCommand(["GET", "festas:ai:rpc:reply:x"]), "hello");
    await client.close();
    assert.equal(client.isOpen, false);
    const wrong = new RespClient({ host: "127.0.0.1", port, username: "ai_bot", password: "nope" });
    await assert.rejects(wrong.connect(), /authentication failed/);
  } finally {
    server.close();
  }
});

test("bridge failures map to fixed, credential-free categories", () => {
  const wrap = (message: string) => new RedisBridgeError("INTERNAL", "Redis bridge connection failed", { cause: new Error(message) });
  assert.equal(bridgeErrorCategory(new RedisBridgeError("TIMEOUT", "x")), "timeout");
  assert.equal(bridgeErrorCategory(wrap("Redis connection failed: ECONNREFUSED")), "connect-econnrefused");
  assert.equal(bridgeErrorCategory(wrap("Redis connect timed out")), "connect-timeout");
  assert.equal(bridgeErrorCategory(wrap("Redis authentication failed")), "auth");
  assert.equal(bridgeErrorCategory(wrap("Redis error: NOPERM")), "acl");
});

test("survival site fitting clears soft forest vegetation, avoids trunks and reports a rejection reason", async () => {
  const { siteProject } = await import("./project-site.js");
  const { world, get } = flatWorld();
  const [x0, z0] = cellOrigin(3, 3);
  for (let x = x0; x < x0 + CELL_SIZE; x++) for (let z = z0; z < z0 + CELL_SIZE; z++) {
    world.set(`${x},65,${z}`, (x + z) % 3 ? "minecraft:tall_grass" : "minecraft:leaf_litter");
  }
  for (let y = 65; y <= 69; y++) world.set(`${x0 + 9},${y},${z0 + 9}`, "minecraft:oak_log");
  for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) world.set(`${x0 + 9 + dx},70,${z0 + 9 + dz}`, "minecraft:oak_leaves");
  world.set(`${x0 + 4},65,${z0}`, "minecraft:oak_log");
  const wall = "minecraft:oak_planks", accent = "minecraft:cobblestone";
  const blocks = [];
  for (let x = 0; x < 5; x++) for (let z = 0; z < 5; z++) {
    blocks.push({ position: [x, 0, z] as [number, number, number], state: accent });
    if (x === 0 || z === 0 || x === 4 || z === 4) for (let y = 1; y <= 2; y++)
      blocks.push({ position: [x, y, z] as [number, number, number], state: wall });
  }
  const plan = { id: "generated-test", blocks, width: 5, depth: 5, billOfMaterials: {}, variant: "v" };
  const selection = { era: "PIONEER_CAMP" as const, district: "camp", purpose: "starter_depot", palette: [accent, wall], avoid: [] };
  const charter = { eraPalettes: { PIONEER_CAMP: { primary: [wall], accent: [accent], road: accent, light: "minecraft:torch" } } } as never;
  const reasons: string[] = [];
  const job = siteProject(survey(get, 3, 3), plan, selection, charter, "AUTONOMOUS_SURVIVAL", 3, 3, r => reasons.push(r));
  assert.ok(job, `forest cell must be buildable (${reasons.join()})`);
  assert.ok(job.blocks.every(({ position: [x, y, z] }) => get(x, y, z) !== "minecraft:oak_log"));
  assert.ok(job.blocks.some(({ position: [x, y, z] }) => get(x, y, z) === "minecraft:tall_grass"));
  assert.equal(new Set(job.blocks.map(b => String(b.position))).size, job.blocks.length);
  assert.ok(job.roads.length >= CELL_SIZE);
  const lit = siteProject(survey(get, 3, 3), plan, selection, charter, "AUTONOMOUS_SURVIVAL", 3, 3, undefined, "lanterns");
  assert.ok(lit);
  assert.ok(lit.blocks.filter(b => b.state === "minecraft:torch").length > 1);
  assert.equal(new Set(lit.blocks.map(b => String(b.position))).size, lit.blocks.length);
  assert.ok(lit.roads.every(p => !lit.blocks.some(b => b.position[0] === p[0] &&
    b.position[2] === p[2] && b.position[1] > p[1])));
  for (let x = x0; x < x0 + CELL_SIZE; x++) for (let z = z0; z < z0 + CELL_SIZE; z++) world.set(`${x},65,${z}`, "minecraft:oak_log");
  assert.equal(siteProject(survey(get, 3, 3), plan, selection, charter, "AUTONOMOUS_SURVIVAL", 3, 3, r => reasons.push(r)), undefined);
  assert.ok(reasons.length === 1);
});

test("the bot speaks through the bridge with plain, schema-valid text and falls back only for an old bridge", async () => {
  const sent: unknown[] = [];
  let code: "INTERNAL" | "LIMIT" | undefined;
  const bridge = {
    async request(input: unknown) {
      sent.push(BridgeRequestSchema.parse(input));
      const { requestId } = input as { requestId: string };
      return (code ? { schemaVersion: 1, requestId, status: "error", snapshotKey: null, error: { code, message: "x" } }
        : { schemaVersion: 1, requestId, status: "ok", snapshotKey: "k", error: null }) as BridgeResponse;
    },
    async getSnapshot() { throw new Error("unused"); }
  } as unknown as ArchitectBridge;
  const architect = new CityArchitect({ world: "world", presenceWorld: "survival", zone: { minX: -256, maxX: 255, minZ: -256, maxZ: 255 },
    maxRadiusCells: 3, bridge, store: memoryStore(), log: () => undefined });
  assert.equal(await architect.say("/op Festas §c Hallo!"), true);
  assert.equal(await architect.say("Psst", "Festas"), true);
  assert.deepEqual(sent.map(r => [(r as { operation: string }).operation, (r as { message: string }).message]),
    [["say", "op Festas c Hallo!"], ["whisper", "Psst"]]);
  code = "LIMIT";
  assert.equal(await architect.say("Gleich"), true, "rate limited speech is not repeated via unsigned chat");
  code = "INTERNAL";
  assert.equal(await architect.say("Alt"), false, "an older bridge without chat falls back");
});
