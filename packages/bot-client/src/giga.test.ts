import test from "node:test";
import assert from "node:assert/strict";
import { validateState } from "@festas/city-planner";
import { ARCHETYPE_IDS, fitPlan, generatePlan, Heightfield, PlanRaster, type MasterPlan } from "@festas/masterplan";
import { BotDatabase } from "./database.js";
import { findRoute, routeBlocker, simplify } from "./giga/route.js";
import { findStance, sameState, scanArea, scanColumn, stanceVerdict, type WorldReader } from "./giga/read.js";
import { buildPackage, makeTiles, pickTile, setTile, splitRect, tally, tileRect, writable } from "./giga/packages.js";
import { emptyMeta, parseMeta, TILE } from "./giga/types.js";
import { conceive, conceptPrompt, kitsFor, parseConcepts, parseReflection, ruleConcepts, type AtelierLLM } from "./giga/atelier.js";
import { GIGA_DEFAULTS, GigaBuilder, packPlan, unpackPlan, type GigaHost } from "./giga/orchestrator.js";
import { rectGap, type Exclusion } from "./giga/zones.js";
import { encodeSite, decodeSite } from "./landmark.js";

/** A world made from a heightfield; writes land in an overlay so tests can apply a package and look again. */
class FakeWorld implements WorldReader {
  readonly overlay = new Map<string, string>();
  constructor(readonly hf: Heightfield, readonly loaded = (x: number, z: number) => hf.inside(x, z)) {}
  block(x: number, y: number, z: number): string | undefined {
    if (!this.loaded(x, z)) return undefined;
    const set = this.overlay.get(`${x},${y},${z}`);
    if (set) return set;
    const ground = this.hf.groundAt(x, z), water = this.hf.waterAt(x, z);
    if (y > ground) return water !== undefined && y <= water ? "minecraft:water" : "minecraft:air";
    if (y === ground) return water !== undefined && water > ground ? "minecraft:sand" : "minecraft:grass_block";
    return y >= ground - 3 ? "minecraft:dirt" : "minecraft:stone";
  }
  name(x: number, y: number, z: number) { return this.block(x, y, z)?.replace(/^minecraft:/, "").replace(/\[.*$/, ""); }
  exact(x: number, y: number, z: number) { return this.block(x, y, z); }
  biome(x: number, _y: number, z: number) { return this.loaded(x, z) ? this.hf.biomeAt(x, z) : undefined; }
  apply(blocks: { position: readonly number[]; state: string }[]) {
    for (const b of blocks) this.overlay.set(`${b.position[0]},${b.position[1]},${b.position[2]}`, b.state);
  }
}

const terrain = (preset: "hills" | "valley" | "river" | "flat" | "coast", size = 320, seed = 7) =>
  Heightfield.synthetic({ seed, minX: -size / 2, minZ: -size / 2, width: size, depth: size, preset });

test("scanning a fake world reproduces the heightfield and reports unloaded columns", async () => {
  const truth = terrain("river", 160);
  const world = new FakeWorld(truth, (x, z) => x < 60);
  const measured = new Heightfield(-80, -80, 160, 160);
  const result = await scanArea(world, measured, { minX: -80, minZ: -80, maxX: 79, maxZ: 79 }, { hint: 64, step: 1 });
  assert.ok(result.measured > 2000);
  assert.ok(result.missing > 0, "columns east of x=60 are not loaded");
  let off = 0, samples = 0;
  for (let x = -78; x < 56; x += 5) for (let z = -78; z < 78; z += 5) {
    samples++;
    if (measured.groundAt(x, z) !== truth.groundAt(x, z)) off++;
  }
  assert.ok(off / samples < 0.05, `${off}/${samples} columns differ`);
  assert.equal(scanColumn(world, 70, 0, 64), "unloaded");
  const dry = scanColumn(world, 0, 40, 64);
  assert.notEqual(dry, "unloaded");
});

test("stances are dry, two-high and standing on natural ground", () => {
  const world = new FakeWorld(terrain("hills", 160));
  const stance = findStance(world, 10, 10, 64);
  assert.ok(stance);
  assert.equal(world.name(stance[0], stance[1], stance[2]), "air");
  assert.equal(world.name(stance[0], stance[1] + 1, stance[2]), "air");
  assert.match(world.name(stance[0], stance[1] - 1, stance[2]) ?? "", /grass_block|dirt|sand|stone/);
  assert.ok(sameState("minecraft:oak_stairs[half=bottom,facing=north]", "oak_stairs[facing=north,half=bottom]"));
  assert.ok(!sameState(undefined, "minecraft:stone"));
});

test("a bot may stand in grass or under treetops but not in a trunk or a berry bush", () => {
  const world = new FakeWorld(terrain("flat", 160));
  const ground = world.hf.groundAt(5, 5);
  world.apply([
    { position: [5, ground + 1, 5], state: "minecraft:short_grass" },
    { position: [6, ground + 1, 5], state: "minecraft:tall_grass" }, { position: [6, ground + 2, 5], state: "minecraft:tall_grass" },
    { position: [7, ground + 1, 5], state: "minecraft:oak_log" },
    { position: [8, ground + 1, 5], state: "minecraft:sweet_berry_bush" },
    { position: [10, ground + 1, 5], state: "minecraft:snow[layers=1]" },
    { position: [11, ground + 1, 5], state: "minecraft:snow[layers=3]" },
    ...[4, 5].map(y => ({ position: [9, ground + y, 5], state: "minecraft:oak_leaves" }))
  ]);
  assert.deepEqual(findStance(world, 5, 5, ground), [5, ground + 1, 5], "short grass at the feet");
  assert.deepEqual(findStance(world, 6, 5, ground), [6, ground + 1, 5], "two-high grass");
  assert.equal(findStance(world, 7, 5, ground), undefined, "a trunk blocks the feet");
  assert.equal(findStance(world, 8, 5, ground), undefined, "berry bushes hurt");
  assert.deepEqual(findStance(world, 9, 5, ground), [9, ground + 1, 5], "leaves overhead are no obstacle");
  assert.deepEqual(findStance(world, 10, 5, ground), [10, ground + 1, 5], "one layer of snow has no collision");
  assert.equal(findStance(world, 11, 5, ground), undefined, "three layers of snow do");
  assert.equal(stanceVerdict(world, 7, 5, ground), "feet_oak_log");
});

test("routes cross a river at its narrowest bridgeable span and never over very wide water", () => {
  const hf = terrain("river", 300, 3);
  const route = findRoute(hf, [-130, -120], [130, 120], { maxSpan: 36 });
  assert.ok(route && route.length >= 2);
  assert.ok(Math.hypot(route[0]![0] + 130, route[0]![1] + 120) <= 3);
  const end = route.at(-1)!;
  assert.ok(Math.hypot(end[0] - 130, end[1] - 120) <= 3);
  const straight = Math.hypot(260, 240);
  let length = 0;
  for (let i = 1; i < route.length; i++) length += Math.hypot(route[i]![0] - route[i - 1]![0], route[i]![1] - route[i - 1]![1]);
  assert.ok(length >= straight * 0.99 && length < straight * 1.8, `route length ${length.toFixed(0)} vs ${straight.toFixed(0)}`);
  const channel = (width: number) => {
    const hf = new Heightfield(-150, -150, 300, 300);
    for (let x = -150; x < 150; x++) for (let z = -150; z < 150; z++) {
      const wet = Math.abs(x) < width / 2;
      hf.set(x, z, wet ? 58 : 70, wet ? 63 : undefined, "minecraft:plains");
    }
    return hf;
  };
  assert.equal(findRoute(channel(80), [-120, 0], [120, 0], { maxSpan: 36 }), undefined, "a 80 block channel is too wide to bridge");
  const narrow = findRoute(channel(24), [-120, 0], [120, 0], { maxSpan: 36 });
  assert.ok(narrow && narrow.length >= 2 && Math.hypot(narrow.at(-1)![0] - 120, narrow.at(-1)![1]) < 3, "a 24 block channel is crossed");
  assert.deepEqual(simplify([[0, 0], [5, 0.2], [10, 0], [10, 10]], 1), [[0, 0], [10, 0], [10, 10]]);
});

test("a road that finds no way can say whether water, slopes, both or nothing held it back", () => {
  type Ground = (x: number, z: number) => { ground: number; wet?: boolean };
  const world = (ground: Ground) => {
    const hf = new Heightfield(-150, -150, 300, 300);
    for (let x = -150; x < 150; x++) for (let z = -150; z < 150; z++) {
      const { ground: y, wet } = ground(x, z);
      hf.set(x, z, y, wet ? 63 : undefined, "minecraft:plains");
    }
    return hf;
  };
  const from: [number, number] = [-120, 0], to: [number, number] = [120, 0];
  const flat = (): { ground: number; wet?: boolean } => ({ ground: 70 });
  // 2 blocks of rise per block of run: steeper than the usual 1.25, still climbable when that limit is lifted.
  const ramp = (x: number, from: number) => Math.min(80, Math.max(0, (x - from) * 2));
  const channel = (x: number, half: number) => Math.abs(x) < half;

  const wide = world(x => channel(x, 40) ? { ground: 58, wet: true } : flat());
  assert.equal(findRoute(wide, from, to, {}), undefined, "an 80 block channel is too wide for the usual span");
  assert.ok(findRoute(wide, from, to, { maxSpan: 100 }), "a longer span crosses it");
  assert.equal(routeBlocker(wide, from, [to]), "water");

  const steep = world(x => ({ ground: 70 + ramp(x, -10) }));
  assert.equal(findRoute(steep, from, to, {}), undefined, "a slope of 2 is too steep for the usual grade");
  assert.ok(findRoute(steep, from, to, { maxGrade: 3 }), "a steeper grade climbs it");
  assert.equal(routeBlocker(steep, from, [to]), "cliff");

  const both = world(x => channel(x + 60, 25) ? { ground: 58, wet: true } : { ground: 70 + ramp(x, 30) });
  assert.equal(routeBlocker(both, from, [to]), "both");

  const pit = world((x, z) => ({ ground: Math.hypot(x + 120, z) < 20 ? 70 : 150 }));
  assert.equal(routeBlocker(pit, from, [to]), "none", "walled in: nothing helps");
});

test("tiles are picked core first, are never picked twice and split along their long side", () => {
  const raster = new PlanRaster({ minX: 0, minZ: 0, maxX: TILE * 5 - 1, maxZ: TILE * 3 - 1 });
  for (let x = 0; x < TILE * 5; x++) for (let z = 0; z < TILE * 3; z++) raster.setSurface(x, z, "street", 0);
  let tiles = makeTiles(raster);
  assert.equal(tiles.cols, 5);
  assert.equal(tiles.rows, 3);
  assert.equal(tally(tiles).todo, 15);
  const seen = new Set<number>();
  for (let n = 0; n < 15; n++) {
    const next = pickTile(tiles, [0, 0], [TILE * 2.5, TILE * 1.5]);
    assert.ok(next !== undefined && !seen.has(next));
    if (n === 0) assert.equal(next, 7, "the centre tile comes first");
    seen.add(next);
    tiles = setTile(tiles, next, n % 4 === 0 ? "p" : "d");
  }
  assert.equal(pickTile(tiles, [0, 0], [0, 0]), undefined);
  assert.deepEqual(tally(tiles), { todo: 0, done: 11, partial: 4, skipped: 0, total: 15 });
  const [a, b] = splitRect(tileRect(tiles, 0));
  assert.equal(a.maxX + 1, b.minX);
  assert.equal(a.minZ, b.minZ);
  assert.equal((a.maxX - a.minX + 1) + (b.maxX - b.minX + 1), TILE);
  const empty = new PlanRaster({ minX: 0, minZ: 0, maxX: TILE - 1, maxZ: TILE - 1 });
  assert.equal(tally(makeTiles(empty)).skipped, 1);
});

test("the bridge only overwrites air, plants and natural terrain", () => {
  assert.ok(writable("minecraft:air", "minecraft:stone_bricks"));
  assert.ok(writable("minecraft:grass_block", "minecraft:dirt_path"));
  assert.ok(writable("minecraft:stone", "minecraft:air"));
  assert.ok(!writable("minecraft:oak_planks", "minecraft:stone"));
  assert.ok(!writable("minecraft:chest", "minecraft:air"));
});

const planFor = (archetype: string, hf: Heightfield, seed: number) => {
  const plan = generatePlan(archetype, { seed, hf, center: [0, 0], radius: 130, kit: "timber_town", name: "Probe", concept: "probe" });
  return fitPlan(plan, hf);
};

test("a package passes the allowlist and block-state validation and is idempotent once applied", () => {
  const hf = terrain("hills", 360, 11);
  const world = new FakeWorld(hf);
  const { plan, raster } = planFor(ARCHETYPE_IDS[0]!, hf, 5);
  const tiles = makeTiles(raster);
  const index = pickTile(tiles, [0, 0], [0, 0])!;
  const rect = tileRect(tiles, index);
  const first = buildPackage({ plan, raster, hf, rect, reader: world });
  assert.equal(first.kind, "ready");
  if (first.kind !== "ready") return;
  assert.ok(first.blocks.length > 200, `${first.blocks.length} blocks`);
  for (const block of first.blocks) {
    assert.doesNotThrow(() => validateState(block.state), block.state);
    assert.ok(block.position[0] >= rect.minX && block.position[0] <= rect.maxX && block.position[2] >= rect.minZ && block.position[2] <= rect.maxZ);
  }
  const chunks = encodeSite(first.blocks, first.origin);
  assert.ok(chunks.length <= 60, "a package must fit the site-chunk budget or be split");
  assert.equal(chunks.flatMap(c => decodeSite(c, first.origin)).length, first.blocks.length);
  world.apply(first.blocks);
  const again = buildPackage({ plan, raster, hf, rect, reader: world });
  assert.ok(again.kind === "empty" || again.kind === "ready" && again.blocks.length < first.blocks.length * 0.1,
    "applied blocks are not placed again");
  const far = buildPackage({ plan, raster, hf, rect, reader: new FakeWorld(hf, () => false) });
  assert.equal(far.kind, "unloaded");
});

test("every archetype yields a valid, non-rectilinear plan that fits the terrain", () => {
  const hf = terrain("hills", 360, 21);
  assert.ok(ARCHETYPE_IDS.length >= 8, "a broad catalogue of layouts");
  const kinds = new Set<string>();
  for (const [n, id] of ARCHETYPE_IDS.entries()) {
    const { plan, raster, report } = planFor(id, hf, 100 + n);
    kinds.add(`${plan.archetype}/${plan.kit}`);
    assert.ok(plan.elements.length > 5, id);
    assert.ok(raster.bounds.maxX > raster.bounds.minX, id);
    assert.ok(Number.isFinite(report.earthworks) && report.gradedColumns >= 0, id);
    const roundTrip: MasterPlan = unpackPlan(packPlan(plan));
    assert.equal(roundTrip.name, plan.name);
    assert.equal(roundTrip.elements.length, plan.elements.length);
  }
  assert.equal(kinds.size, ARCHETYPE_IDS.length);
});

const flat: AtelierLLM = {
  ready: () => true, visionReady: () => false,
  json: async () => ({ candidates: "not a list" }),
  see: async () => undefined
};

test("the atelier survives garbage answers and always ends with a deterministic design", async () => {
  const hf = terrain("hills", 360, 4);
  const exp = { archetypes: [], kits: [], signatures: [], lessons: { v: 1 as const, history: [], defects: {}, notes: [], best: {} } };
  assert.deepEqual(parseConcepts({ nonsense: true }, hf, [0, 0], 200), []);
  assert.deepEqual(parseConcepts({ candidates: [{ archetype: "does-not-exist", kit: "x", name: "A", concept: "b" }] }, hf, [0, 0], 200), []);
  const rules = ruleConcepts(hf, [0, 0], 200, 9, exp);
  assert.ok(rules.length >= 2);
  const made = await conceive({ hf, center: [0, 0], maxRadius: 200, seed: 9, llm: flat, exp });
  assert.ok(made.drafts.length >= 1);
  assert.equal(made.source, "rules");
  assert.equal(parseReflection({ verdict: "dunno" }, ARCHETYPE_IDS[0]!), undefined);
  const noLlm = await conceive({ hf, center: [0, 0], maxRadius: 200, seed: 9, exp });
  assert.ok(noLlm.drafts.length >= 1);
});

test("the atelier takes a valid free-tier concept and a founding concept only when authorised", async () => {
  const hf = terrain("hills", 360, 4);
  const exp = { archetypes: [], kits: [], signatures: [], lessons: { v: 1 as const, history: [], defects: {}, notes: [], best: {} } };
  const calls: string[] = [];
  const concept = { archetype: ARCHETYPE_IDS[0], kit: "timber_town", name: "Eichenfurt", concept: "Ein Dorf am Hang.", radius: 120, knobs: {} };
  const llm: AtelierLLM = {
    ready: () => true, visionReady: () => false, see: async () => undefined,
    json: async () => { calls.push("free"); return { candidates: [concept] }; },
    founding: async () => { calls.push("paid"); return { candidates: [{ ...concept, name: "Schwarzfels" }] }; }
  };
  const made = await conceive({ hf, center: [0, 0], maxRadius: 200, seed: 3, llm, exp });
  assert.ok(made.drafts.some(d => d.plan.name === "Eichenfurt" || d.plan.name === "Schwarzfels"));
  assert.ok(calls.length >= 1 && calls.length <= 2);
});

function fakeBot(world: FakeWorld, at: [number, number, number]) {
  const position = {
    x: at[0] + 0.5, y: at[1], z: at[2] + 0.5,
    offset(dx: number, dy: number, dz: number) { return { x: this.x + dx, y: this.y + dy, z: this.z + dz }; }
  };
  const bot = {
    entity: { position },
    blockAt(p: { x: number; y: number; z: number }) {
      const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
      const name = world.name(x, y, z);
      return name === undefined ? null : { name, getProperties: () => ({}) };
    }
  };
  return { bot: bot as never, move(x: number, z: number) { position.x = x + 0.5; position.z = z + 0.5; } };
}

test("a mostly flooded site is dropped mid-tour instead of scanning the whole ring", async () => {
  const db = new BotDatabase(":memory:");
  const size = 1100;
  const hf = new Heightfield(-size / 2, -size / 2, size, size);
  for (let x = hf.minX; x <= hf.maxX; x++) for (let z = hf.minZ; z <= hf.maxZ; z++) {
    const wet = ((x % 90) + 90) % 90 < 50;
    hf.set(x, z, 60, wet ? 64 : undefined, "minecraft:plains");
  }
  const world = new FakeWorld(hf);
  const { bot, move } = fakeBot(world, [0, 61, 0]);
  let clock = 1_700_000_000_000;
  const host: GigaHost = {
    bot, alive: () => true, now: () => clock,
    travel: async (x, z) => { move(Math.round(x), Math.round(z)); return "moved"; },
    queue: () => { throw new Error("a flooded site must not be built"); }, note: () => undefined, say: () => undefined
  };
  const giga = new GigaBuilder(db, "early", { ...GIGA_DEFAULTS, minDistance: 300, maxDistance: 400 });
  const outcomes: string[] = [];
  for (let tick = 0; tick < 80 && !outcomes.includes("giga-site-rejected"); tick++) {
    outcomes.push((await giga.step(host, 12))!);
    clock += 60_000;
  }
  assert.ok(outcomes.includes("giga-site-rejected"), outcomes.join());
  const scanned = outcomes.filter(o => o === "giga-scanned").length;
  assert.ok(scanned >= 3 && scanned <= 5, `${scanned} points scanned before the verdict of a ring with 18+ points`);
  const meta = parseMeta(db.getGiga(giga.active()!.id)!.meta);
  assert.equal(meta.scout.tries, 1);
  assert.equal(meta.scout.rejected.length, 1);
});

test("the gigabuild state machine founds a project, scouts, plans and queues a first package", async () => {
  const db = new BotDatabase(":memory:");
  const hf = terrain("hills", 1100, 5);
  const world = new FakeWorld(hf);
  const { bot, move } = fakeBot(world, [0, hf.groundAt(0, 0) + 1, 0]);
  const queued: { state: unknown; chunks: string[] }[] = [];
  const notes: string[] = [];
  let clock = 1_700_000_000_000;
  const host: GigaHost = {
    bot, alive: () => true, now: () => clock,
    travel: async (x, z) => { move(Math.round(x), Math.round(z)); return "moved"; },
    queue: (state, chunks) => { queued.push({ state, chunks }); },
    note: s => notes.push(s), say: () => undefined
  };
  const giga = new GigaBuilder(db, "test", { ...GIGA_DEFAULTS, minDistance: 300, maxDistance: 400 });
  assert.equal(giga.want({ works: 2, now: clock }).ready, false, "needs a few ordinary works first");
  assert.equal(giga.want({ works: 12, now: clock }).ready, true);
  let outcome: string | undefined;
  for (let tick = 0; tick < 400 && !queued.length; tick++) {
    outcome = await giga.step(host, 12);
    clock += 60_000;
    assert.ok(outcome !== undefined);
  }
  assert.equal(queued.length, 1, `last outcome ${outcome}`);
  const active = giga.active()!;
  assert.equal(active.status, "building");
  const meta = parseMeta(db.getGiga(active.id)!.meta);
  assert.equal(meta.stage, "build");
  assert.ok(meta.atelier.round >= 2, "the idea was reconsidered at least once");
  assert.ok(meta.atelier.thoughts.length >= 2);
  assert.ok(meta.tiles && tally(meta.tiles).todo > 0);
  assert.ok(notes.some(n => n.startsWith("Idee:")));
  assert.ok(giga.want({ works: 0, now: clock }).active, "an active project keeps the director's goal");
  assert.ok(queued[0]!.chunks.length >= 1 && queued[0]!.chunks.length <= 60);
  const state = queued[0]!.state as { kind: string; siteChunks: number; phases: number };
  assert.equal(state.kind, "giga");
  assert.equal(state.siteChunks, state.phases);
  assert.deepEqual(emptyMeta("x", [0, 0], 1).stage, "scout");

  // Build the first package for real, then fast-forward to the last tile and watch the project finish and start its Fernweg.
  const applyAndFinish = (item: { state: unknown; chunks: string[] }) => {
    const st = item.state as import("./landmark.js").LandmarkState;
    const blocks = item.chunks.flatMap(c => decodeSite(c, st.origin));
    world.apply(blocks);
    giga.onPackage(host, st, true, blocks.length);
    return blocks.length;
  };
  const built = applyAndFinish(queued[0]!);
  assert.ok(built > 100);
  const afterFirst = parseMeta(db.getGiga(active.id)!.meta);
  assert.equal(afterFirst.current, undefined, "the finished tile is closed");
  assert.equal(tally(afterFirst.tiles!).done, 1);
  const todoBefore = tally(afterFirst.tiles!).todo;
  const rest = { ...afterFirst, tiles: { ...afterFirst.tiles!, state: afterFirst.tiles!.state.replace(/\./g, "d").replace("d", ".") } };
  db.setGigaMeta(active.id, "building", JSON.stringify(rest), clock);
  const firstQueued = queued.length;
  for (let tick = 0; tick < 60 && queued.length === firstQueued; tick++) { await giga.step(host, 12); clock += 5_000; }
  assert.equal(queued.length, firstQueued + 1, "the remaining tile is queued");
  assert.ok(todoBefore > 5);
  applyAndFinish(queued.at(-1)!);
  for (let tick = 0; tick < 5 && db.getGiga(active.id)!.status !== "complete"; tick++) { await giga.step(host, 12); clock += 5_000; }
  assert.equal(db.getGiga(active.id)!.status, "complete");
  const lessons = giga.lessons();
  assert.equal(lessons.history.length, 1);
  assert.ok(lessons.notes[0]!.includes("Runden"));
  const leg = giga.projects().find(p => p.meta?.leg);
  assert.ok(leg, "the finished site starts a road toward home");
  const before = queued.length;
  for (let tick = 0; tick < 120 && queued.length === before; tick++) { await giga.step(host, 12); clock += 5_000; }
  assert.equal(queued.length, before + 1, "the Fernweg queues its first stretch");
  const road = queued.at(-1)!.chunks.flatMap(c => decodeSite(c, (queued.at(-1)!.state as { origin: [number, number, number] }).origin));
  assert.ok(road.length >= 1 && road.some(b => /dirt_path|gravel|cobblestone|stone_bricks|coarse_dirt|packed_mud|mud_bricks/.test(b.state)),
    `the stretch lays a road surface: ${road.length} blocks, ${[...new Set(road.map(b => b.state))].slice(0, 14).join(" ")}`);
  const footprints = giga.footprints();
  assert.ok(footprints.some(f => f.kind === "giga" && f.disposition === "active"));
  assert.ok(footprints.some(f => f.kind === "fernweg"));
});

const relabel = (hf: Heightfield, biome: string) => {
  for (let x = hf.minX; x <= hf.maxX; x++) for (let z = hf.minZ; z <= hf.maxZ; z++) hf.set(x, z, hf.groundAt(x, z), hf.waterAt(x, z), biome, hf.canopyAt(x, z));
  return hf;
};
const ARID_KITS = ["sunlit_sandstone", "terracotta_mesa"];
const noExperience = { archetypes: [], kits: [], signatures: [], lessons: { v: 1 as const, history: [], defects: {}, notes: [], best: {} } };

test("the style follows the biome: no sandstone on green land, from the rules, the model or the prompt, and sandstone in the desert", async () => {
  const green = relabel(terrain("hills", 360, 4), "minecraft:plains");
  for (let seed = 1; seed < 30; seed++) {
    const kits = kitsFor(green, [0, 0], 200, seed);
    assert.ok(kits.length >= 3 && ARID_KITS.every(k => !kits.includes(k)), `seed ${seed}: ${kits.join()}`);
  }
  assert.ok(ruleConcepts(green, [0, 0], 200, 9, noExperience).every(c => !ARID_KITS.includes(c.kit)));
  const asked = parseConcepts({ candidates: [{ archetype: ARCHETYPE_IDS[0], kit: "sunlit_sandstone", name: "Sandburg", concept: "Eine Stadt aus Sandstein.", radius: 120 }] }, green, [0, 0], 200);
  assert.equal(asked.length, 1);
  assert.ok(!ARID_KITS.includes(asked[0]!.kit), "the model's forbidden kit is replaced");
  const made = await conceive({ hf: green, center: [0, 0], maxRadius: 200, seed: 3, exp: noExperience, llm: {
    ready: () => true, visionReady: () => false, see: async () => undefined,
    json: async () => ({ candidates: [{ archetype: ARCHETYPE_IDS[0], kit: "terracotta_mesa", name: "Lehmburg", concept: "Eine Stadt aus Lehm.", radius: 120 }] })
  } });
  assert.ok(made.drafts.length >= 1 && made.drafts.every(d => !ARID_KITS.includes(d.plan.kit) && d.plan.districts.every(x => !ARID_KITS.includes(x.kit))));
  const prompt = conceptPrompt("brief", noExperience, { plains: 1 });
  assert.ok(!prompt.system.includes("sunlit_sandstone") && prompt.system.includes("timber_town"), "the prompt lists only the kits the land allows");

  const desert = relabel(terrain("hills", 360, 4), "minecraft:desert");
  assert.ok(kitsFor(desert, [0, 0], 200, 5).slice(0, 2).some(k => ARID_KITS.includes(k)), "arid kits lead in the desert");
  assert.ok(conceptPrompt("brief", noExperience, { desert: 1 }).system.includes("sunlit_sandstone"));
});

/** Drive a project on 1100x1100 hills until the predicate holds for its meta; returns the pieces the tests need. */
async function driveUntil(stop: (meta: ReturnType<typeof parseMeta>) => boolean, zones: () => Exclusion[] = () => []) {
  const db = new BotDatabase(":memory:");
  const hf = terrain("hills", 1100, 5);
  const world = new FakeWorld(hf);
  const { bot, move } = fakeBot(world, [0, hf.groundAt(0, 0) + 1, 0]);
  let clock = 1_700_000_000_000;
  const notes: string[] = [];
  const host: GigaHost = {
    bot, alive: () => true, now: () => clock, zones: () => zones(),
    travel: async (x, z) => { move(Math.round(x), Math.round(z)); return "moved"; },
    queue: () => undefined, note: s => notes.push(s), say: () => undefined
  };
  const giga = new GigaBuilder(db, "site", { ...GIGA_DEFAULTS, minDistance: 300, maxDistance: 400 });
  const outcomes: string[] = [];
  for (let tick = 0; tick < 400; tick++) {
    outcomes.push((await giga.step(host, 12))!);
    clock += 60_000;
    const active = giga.active();
    if (active && stop(parseMeta(db.getGiga(active.id)!.meta))) break;
  }
  return { db, giga, host, notes, outcomes, hf, tick: () => { clock += 60_000; } };
}

test("a new site keeps clear of the home settlement, other works and finished projects", async () => {
  const home: Exclusion = { minX: -300, minZ: -300, maxX: 300, maxZ: 300, reason: "die Heimatsiedlung" };
  const run = await driveUntil(m => m.scout.waypoints.length > 0, () => [home]);
  const meta = parseMeta(run.db.getGiga(run.giga.active()!.id)!.meta);
  assert.ok(meta.scout.waypoints.length > 0, run.outcomes.slice(-4).join());
  assert.ok(rectGap(meta.center[0], meta.center[1], home) >= GIGA_DEFAULTS.scanRadius + 70, `site ${meta.center} lies ${rectGap(meta.center[0], meta.center[1], home)} blocks off the settlement`);

  // A finished project and a road reserve their ground too; an abandoned try that built nothing does not.
  const finished = emptyMeta("done-1", [0, 0], 1);
  Object.assign(finished, { name: "Alt-Eichenfurt", stage: "done", center: [900, 900], radius: 200, stats: { blocks: 9000, tiles: 30, partial: 0, roads: 0 } });
  run.db.putGiga({ id: "done-1", scope: "site", status: "complete", name: "Alt-Eichenfurt", meta: JSON.stringify(finished), plan: "", terrain: "", raster: "", createdAt: 1, updatedAt: 1 });
  const road = emptyMeta("road-1", [0, 0], 2);
  Object.assign(road, { name: "Fernweg 1", stage: "done", center: [1500, 0], leg: { to: [2500, 0], parent: "done-1", ordinal: 1, kit: "timber_town", end: [2000, 0] }, stats: { blocks: 400, tiles: 5, partial: 0, roads: 0 } });
  run.db.putGiga({ id: "road-1", scope: "site", status: "complete", name: "Fernweg 1", meta: JSON.stringify(road), plan: "", terrain: "", raster: "", createdAt: 2, updatedAt: 2 });
  const nothing = emptyMeta("none-1", [0, 0], 3);
  Object.assign(nothing, { name: "Nichts", stage: "done", center: [-900, -900], radius: 200 });
  run.db.putGiga({ id: "none-1", scope: "site", status: "abandoned", name: "Nichts", meta: JSON.stringify(nothing), plan: "", terrain: "", raster: "", createdAt: 3, updatedAt: 3 });
  const zones = run.giga.exclusions(run.host);
  assert.ok(zones.some(z => z.reason.includes("Alt-Eichenfurt") && rectGap(900, 900, z) === 0 && rectGap(900 + 260, 900, z) === 0));
  assert.ok(zones.some(z => z.reason.includes("Fernweg 1") && rectGap(1750, 0, z) < 25), "the whole road is reserved, not only its ends");
  assert.ok(!zones.some(z => rectGap(-900, -900, z) === 0), "an abandoned attempt reserves nothing");
});

test("a project whose site reaches the settlement is abandoned, and a forbidden style that is already being built stops the project", async () => {
  let zones: Exclusion[] = [];
  const run = await driveUntil(m => m.stage === "revise" || m.stage === "verify", () => zones);
  const id = run.giga.active()!.id;
  const meta = parseMeta(run.db.getGiga(id)!.meta);
  assert.ok(meta.stage === "revise" || meta.stage === "verify", run.outcomes.slice(-3).join());

  // Style: sandstone with blocks already placed on green land.
  run.db.setGigaMeta(id, "building", JSON.stringify({ ...meta, stage: "build", kit: "sunlit_sandstone", stats: { ...meta.stats, blocks: 800 } }), 2);
  assert.equal(await run.giga.step(run.host, 12), "giga-abandoned");
  assert.ok(run.notes.some(n => n.includes("Baustil")), run.notes.slice(-2).join());

  // Settlement: the same kind of project, but now the home zone covers its centre (what happened to project #8).
  run.db.setGigaMeta(id, "planning", JSON.stringify({ ...meta, stage: "revise", stats: { ...meta.stats } }), 3);
  zones = [{ minX: meta.center[0] - 60, minZ: meta.center[1] - 60, maxX: meta.center[0] + 60, maxZ: meta.center[1] + 60, reason: "die Heimatsiedlung" }];
  assert.equal(await run.giga.step(run.host, 12), "giga-abandoned");
  assert.equal(run.db.getGiga(id)!.status, "abandoned");
  assert.ok(run.notes.some(n => n.includes("überschneidet die Heimatsiedlung")), run.notes.slice(-2).join());
});
