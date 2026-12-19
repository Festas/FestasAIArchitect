import test from "node:test";
import assert from "node:assert/strict";
import { fbm, generatePlan, fitPlan, Heightfield, ridged, scoreSite, SEA_LEVEL, smoothstep, ARCHETYPE_IDS, type MacroRegionData } from "@festas/masterplan";
import { AtlasDocumentSchema, type StampBlock } from "@festas/shared";
import { buildAtlas } from "@festas/world-brain";
import { BotDatabase } from "./database.js";
import { makeTiles } from "./giga/packages.js";
import { GIGA_DEFAULTS, GigaBuilder, LEG_PROGRESS, legEnds, legFallbackEnds, packPlan, ROUTER_VERSION, STAMP_TILE, unpackPlan, type GigaHost } from "./giga/orchestrator.js";
import { borderExclusions, SEEK_DEFAULTS, SiteSeeker, type SeekHost, type SeekResult } from "./giga/seek.js";
import { packRegion, RegionCache, unpackRegion, WorldQueryError, type ColumnStep, type WorldIndex, type WorldSurvey } from "./giga/survey.js";
import { emptyMeta, parseMeta, type GigaMeta } from "./giga/types.js";
import { rectGap, type Exclusion } from "./giga/zones.js";

interface Column { ground: number; water?: number; biome: string; canopy: number }

const HOME: Exclusion = { minX: -300, minZ: -300, maxX: 300, maxZ: 300, reason: "die Heimatsiedlung" };

/**
 * A world of a few thousand blocks: the settlement around the origin, an ocean in the west, a mountain range in the
 * north-east, a desert in the south and rolling green land with the odd lake in between.
 */
function column(x: number, z: number): Column {
  if (x < -2200) return { ground: 40, water: SEA_LEVEL - 1, biome: "minecraft:ocean", canopy: 0 };
  if (x > 1200 && x < 2600 && z < -1200 && z > -2600) {
    const ridge = ridged(5, x, z, 180, 4) * smoothstep(1200, 1700, x) * smoothstep(-1200, -1700, z);
    return { ground: Math.round(75 + ridge * 90), biome: "minecraft:stony_peaks", canopy: 0 };
  }
  if (z > 2600) return { ground: Math.round(70 + fbm(3, x, z, 140, 3) * 6), biome: "minecraft:desert", canopy: 0 };
  const lake = fbm(77, x, z, 220, 3) < 0.2;
  const ground = Math.round(68 + fbm(11, x, z, 300, 4) * 12);
  if (lake) return { ground: 57, water: SEA_LEVEL - 1, biome: "minecraft:river", canopy: 0 };
  const forest = fbm(5, x, z, 400, 2) > 0.6;
  return { ground, biome: forest ? "minecraft:forest" : "minecraft:plains", canopy: forest && fbm(9, x, z, 7, 1) > 0.6 ? 6 : 0 };
}

interface World { survey: WorldSurvey & { calls: { index: number; macro: number; columns: number; pregen: number } }; reach(radius: number): void }

/** Answers survey requests from `column`; only the ground within `generated` blocks of the origin exists until a pregeneration extends it. */
function syntheticWorld(generated: number, options: { chunky?: boolean; border?: number; ground?: (x: number, z: number) => Column } = {}): World {
  let radius = generated, version = 1;
  const at = options.ground ?? column;
  const calls = { index: 0, macro: 0, columns: 0, pregen: 0 };
  const exists = (x: number, z: number) => Math.hypot(x, z) <= radius;
  const survey: World["survey"] = {
    calls,
    async index(): Promise<WorldIndex> {
      calls.index++;
      const regions = [];
      const span = Math.ceil(radius / 512) + 1;
      for (let rx = -span; rx <= span; rx++) for (let rz = -span; rz <= span; rz++) {
        const cx = rx * 512 + 256, cz = rz * 512 + 256;
        if (Math.hypot(cx, cz) - 362 <= radius) regions.push({ rx, rz, stamp: version, kib: 4_000 });
      }
      return { regions, spawn: [0, 0], border: options.border ?? 0, chunky: options.chunky ?? true };
    },
    async macro(rx: number, rz: number): Promise<MacroRegionData> {
      calls.macro++;
      const palette: string[] = [];
      const cells = 256;
      const out = { gen: new Uint8Array(cells), ground: new Int16Array(cells), wet: new Uint8Array(cells), depth: new Uint8Array(cells), rough: new Uint8Array(cells),
        tree: new Uint8Array(cells), built: new Uint8Array(cells), biome: new Uint16Array(cells), claim: new Uint8Array(cells) };
      for (let j = 0; j < 16; j++) for (let i = 0; i < 16; i++) {
        const k = j * 16 + i, x0 = (rx * 16 + i) * 32, z0 = (rz * 16 + j) * 32;
        if (!exists(x0 + 16, z0 + 16)) continue;
        let wet = 0, trees = 0, lo = Infinity, hi = -Infinity, deepest = 0, built = 0;
        for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) {
          const x = x0 + a * 8 + 4, z = z0 + b * 8 + 4, c = at(x, z);
          if (c.water !== undefined) { wet++; deepest = Math.max(deepest, c.water - c.ground + 1); }
          if (c.canopy > 0) trees++;
          if (x >= HOME.minX && x <= HOME.maxX && z >= HOME.minZ && z <= HOME.maxZ) built++;
          lo = Math.min(lo, c.ground); hi = Math.max(hi, c.ground);
        }
        const biome = at(x0 + 16, z0 + 16).biome;
        let id = palette.indexOf(biome);
        if (id < 0) id = palette.push(biome) - 1;
        out.gen[k] = 1; out.ground[k] = at(x0 + 16, z0 + 16).ground; out.wet[k] = Math.round(wet / 16 * 100); out.depth[k] = Math.min(255, deepest);
        out.rough[k] = hi - lo; out.tree[k] = Math.round(trees / 16 * 100); out.built[k] = Math.round(built / 16 * 100); out.biome[k] = id;
      }
      return { rx, rz, stamp: version, palette, ...out };
    },
    async columns(hf: Heightfield, area, step: ColumnStep) {
      calls.columns++;
      let measured = 0, missing = 0;
      for (let z = Math.max(area.minZ, hf.minZ); z <= Math.min(area.maxZ, hf.maxZ); z += step) {
        for (let x = Math.max(area.minX, hf.minX); x <= Math.min(area.maxX, hf.maxX); x += step) {
          if (!exists(x, z)) { missing++; continue; }
          const c = at(x, z);
          for (let dz = 0; dz < step; dz++) for (let dx = 0; dx < step; dx++) hf.set(x + dx, z + dz, c.ground, c.water, c.biome, c.canopy);
          measured++;
        }
      }
      return { measured, missing };
    },
    async pregen() {
      calls.pregen++;
      radius = 4_400; version++;
      return { accepted: true, retryInSeconds: 0, detail: "Chunky läuft." };
    }
  };
  return { survey, reach: r => { radius = r; version++; } };
}

const exp = { archetypes: [], kits: [], signatures: [], lessons: { v: 1 as const, history: [], defects: {}, notes: [], best: {} } };
const SMALL = { ...SEEK_DEFAULTS, scanRadius: 200, planRadius: 170, minDistance: 450, reach: 3_500, field: 4, finalists: 2 };

/** Steps the seeker until it stops working; the clock moves on by `tickMs` per step. */
async function runSeeker(seeker: SiteSeeker, host: SeekHost, meta: ReturnType<typeof emptyMeta>, clock: { now: number }, tickMs = 5_000, limit = 400) {
  const phases: string[] = [];
  let result: SeekResult = { kind: "working", outcome: "start" };
  for (let tick = 0; tick < limit && result.kind === "working"; tick++) {
    result = await seeker.step(host, meta, exp);
    phases.push(meta.macro!.phase);
    clock.now += tickMs;
  }
  return { result, phases };
}

test("the site search studies the world map in rounds and settles on dry, gentle ground clear of the settlement", async () => {
  const world = syntheticWorld(4_200);
  const clock = { now: 1_700_000_000_000 };
  const notes: string[] = [];
  const host: SeekHost = { survey: world.survey, now: () => clock.now, note: s => notes.push(s), exclusions: () => [HOME] };
  const meta = emptyMeta("m1", [0, 0], 4242);
  const seeker = new SiteSeeker(undefined, SMALL);
  const { result, phases } = await runSeeker(seeker, host, meta, clock);
  assert.equal(result.kind, "chosen", `${phases.slice(-3).join()} ${notes.slice(-2).join(" | ")}`);
  if (result.kind !== "chosen") return;

  const order = ["survey", "rank", "refine", "trial", "detail"].map(p => phases.indexOf(p));
  assert.ok(order.every((at, n) => at >= 0 && (n === 0 || at > order[n - 1]!)), `the rounds run in order: ${order.join()}`);
  for (const round of ["Runde 1", "Runde 2", "Runde 3", "Runde 4"]) assert.ok(notes.some(n => n.startsWith(round)), `the chronicle mentions ${round}`);
  assert.ok(world.survey.calls.macro >= 20, "the whole map was read");

  assert.ok(rectGap(result.center[0], result.center[1], HOME) >= 200, `the site lies ${rectGap(result.center[0], result.center[1], HOME)} blocks off the settlement`);
  const site = scoreSite(result.hf, result.center, 150);
  assert.ok(site.score > 0.45 && site.metrics.wet! < 0.2 && site.metrics.steep! < 0.2, `${site.score} ${JSON.stringify(site.metrics)}`);
  assert.ok(result.hf.stats({ minX: result.center[0] - 150, minZ: result.center[1] - 150, maxX: result.center[0] + 150, maxZ: result.center[1] + 150 }, 4).unknown === 0);
  const field = meta.macro!.field;
  assert.ok(field.length >= 1 && field.every(f => f.trial !== undefined && f.site !== undefined), "every finalist was drawn and measured");
  assert.ok(Math.hypot(result.center[0] - field[0]!.x, result.center[1] - field[0]!.z) <= 60, "the terrain profile only nudges the pick");
});

test("a place that fails the exact survey is dropped and the next of the field is examined", async () => {
  const world = syntheticWorld(4_200);
  const clock = { now: 1_700_000_000_000 };
  const notes: string[] = [];
  const host: SeekHost = { survey: world.survey, now: () => clock.now, note: s => notes.push(s), exclusions: () => [HOME] };
  const meta = emptyMeta("m2", [0, 0], 99);
  const seeker = new SiteSeeker(undefined, SMALL);
  const first = await runSeeker(seeker, host, meta, clock);
  assert.equal(first.result.kind, "chosen");
  if (first.result.kind !== "chosen") return;
  const before = meta.macro!.field.length;
  seeker.reject(meta, "zu steil", host);
  assert.equal(meta.macro!.field.length, before - 1);
  assert.equal(meta.scout.rejected.length, 1);
  assert.equal(meta.scout.tries, 1);
  assert.ok(notes.some(n => n.includes("verworfen: zu steil")));
  if (before < 2) return;
  const second = await runSeeker(seeker, host, meta, clock);
  assert.equal(second.result.kind, "chosen");
  if (second.result.kind !== "chosen") return;
  assert.ok(Math.hypot(second.result.center[0] - first.result.center[0], second.result.center[1] - first.result.center[1]) > 200, "a different place");
});

test("when the generated map holds no site the architect has the server generate more, then looks again", async () => {
  const world = syntheticWorld(650);
  const clock = { now: 1_700_000_000_000 };
  const notes: string[] = [];
  const host: SeekHost = { survey: world.survey, now: () => clock.now, note: s => notes.push(s), exclusions: () => [HOME] };
  const meta = emptyMeta("m3", [0, 0], 7);
  const seeker = new SiteSeeker(undefined, SMALL);
  const { result, phases } = await runSeeker(seeker, host, meta, clock);
  assert.equal(world.survey.calls.pregen, 1, `${phases.join(" ")}`);
  assert.equal(result.kind, "chosen", notes.slice(-2).join(" | "));
  assert.ok(phases.includes("pregen"));
  assert.ok(notes.some(n => n.includes("Chunky") || n.includes("erzeugen")));
  assert.equal(meta.macro!.pregens, 1);

  // Without Chunky nothing can be generated: the search ends with a clear reason instead of waiting.
  const bare = syntheticWorld(650, { chunky: false });
  const none = await runSeeker(new SiteSeeker(undefined, SMALL), { ...host, survey: bare.survey }, emptyMeta("m4", [0, 0], 7), clock);
  assert.equal(none.result.kind, "none");
  assert.equal(bare.survey.calls.pregen, 0);
});

test("a surveyed region is kept between runs, a changed region file is read again, and the world border is respected", async () => {
  const stored = new Map<string, string>();
  const cache = new RegionCache({ get: k => stored.get(k), set: (k, v) => stored.set(k, v) }, "t:");
  const world = syntheticWorld(1_800);
  const clock = { now: 1_700_000_000_000 };
  const host: SeekHost = { survey: world.survey, now: () => clock.now, note: () => undefined, exclusions: () => [HOME] };
  const loadAll = async (seeker: SiteSeeker) => {
    const meta = emptyMeta("c", [0, 0], 1);
    for (let tick = 0; tick < 80; tick++) { await seeker.step(host, meta, exp); if (meta.macro!.phase !== "survey") break; }
    return meta.macro!.loaded;
  };
  const first = await loadAll(new SiteSeeker(cache, SMALL));
  const reads = world.survey.calls.macro;
  assert.ok(first > 10 && reads === first);
  const second = await loadAll(new SiteSeeker(cache, SMALL));
  assert.equal(second, first);
  assert.equal(world.survey.calls.macro, reads, "a second run reads the cache, not the server");
  world.reach(1_800);
  await loadAll(new SiteSeeker(cache, SMALL));
  assert.equal(world.survey.calls.macro, reads + first, "every region file changed, so every region is read again");

  const strips = borderExclusions(1_000, 400);
  assert.equal(strips.length, 4);
  assert.ok(strips.some(s => rectGap(900, 0, s) === 0) && !strips.some(s => rectGap(0, 0, s) === 0 || rectGap(500, 500, s) === 0));
  assert.deepEqual(borderExclusions(0, 400), [], "no border, nothing to keep clear of");
});

test("a region the server only partly reached is asked for again, and stays out of the store while it is incomplete", async () => {
  const stored = new Map<string, string>();
  const cache = new RegionCache({ get: k => stored.get(k), set: (k, v) => stored.set(k, v) }, "p:");
  const world = syntheticWorld(1_800);
  const clock = { now: 1_700_000_000_000 };
  // Every first answer for a region lacks half of its cells (the server ran into its deadline); a second look completes it.
  const seen = new Map<string, number>();
  const alwaysPartial = new Set<string>();
  const survey: WorldSurvey = {
    ...world.survey,
    async macro(rx, rz) {
      const key = `${rx},${rz}`, n = (seen.get(key) ?? 0) + 1;
      seen.set(key, n);
      const full = await world.survey.macro(rx, rz);
      if (n === 1 || alwaysPartial.has(key)) {
        const gen = Uint8Array.from(full.gen as ArrayLike<number>, (g, k) => g === 1 && k % 2 === 0 ? 2 : g);
        return { ...full, gen };
      }
      return full;
    }
  };
  const host: SeekHost = { survey, now: () => clock.now, note: () => undefined, exclusions: () => [HOME] };
  const meta = emptyMeta("pa", [0, 0], 1);
  const seeker = new SiteSeeker(cache, SMALL);
  for (let tick = 0; tick < 80; tick++) { await seeker.step(host, meta, exp); if (meta.macro!.phase !== "survey") break; }
  assert.ok(meta.macro!.loaded > 10);
  assert.ok([...seen.values()].every(n => n === 2), "each region was read twice");
  assert.equal(stored.size, meta.macro!.loaded, "the completed regions were stored");

  // A region that stays incomplete is used for this search but is not stored for the next one.
  const [stuckRx, stuckRz] = [...seen.keys()][0]!.split(",").map(Number) as [number, number];
  stored.clear(); seen.clear(); alwaysPartial.add(`${stuckRx},${stuckRz}`);
  const again = new SiteSeeker(cache, SMALL), meta2 = emptyMeta("pb", [0, 0], 1);
  for (let tick = 0; tick < 80; tick++) { await again.step(host, meta2, exp); if (meta2.macro!.phase !== "survey") break; }
  assert.equal(stored.size, meta2.macro!.loaded - 1, "only the stuck region is missing from the store");
  assert.ok(!stored.has(`p:${stuckRx},${stuckRz}`));
});

test("a restart between the survey and the ranking reloads the map and goes on instead of finding nothing", async () => {
  const stored = new Map<string, string>();
  const cache = new RegionCache({ get: k => stored.get(k), set: (k, v) => stored.set(k, v) }, "r:");
  const world = syntheticWorld(4_200);
  const clock = { now: 1_700_000_000_000 };
  const host: SeekHost = { survey: world.survey, now: () => clock.now, note: () => undefined, exclusions: () => [HOME] };
  const meta = emptyMeta("rs", [0, 0], 4242);
  const first = new SiteSeeker(cache, SMALL);
  for (let tick = 0; tick < 200 && meta.macro?.phase !== "rank"; tick++) { await first.step(host, meta, exp); clock.now += 5_000; }
  assert.equal(meta.macro!.phase, "rank");
  const reads = world.survey.calls.macro;
  const { result } = await runSeeker(new SiteSeeker(cache, SMALL), host, meta, clock);
  assert.equal(result.kind, "chosen", "the new process found a site on the reloaded map");
  assert.equal(world.survey.calls.macro, reads, "the regions came from the store, not from the server");
});

test("a region survives the trip through the key-value store unchanged and garbage reads as nothing", () => {
  const region: MacroRegionData = {
    rx: -3, rz: 7, stamp: 1_760_000_000, palette: ["minecraft:plains", "minecraft:river"],
    gen: Uint8Array.from({ length: 256 }, (_, k) => k % 3), ground: Int16Array.from({ length: 256 }, (_, k) => k - 40),
    wet: Uint8Array.from({ length: 256 }, (_, k) => k % 101), depth: Uint8Array.from({ length: 256 }, (_, k) => k % 9),
    rough: Uint8Array.from({ length: 256 }, (_, k) => k % 30), tree: Uint8Array.from({ length: 256 }, (_, k) => k % 100),
    built: Uint8Array.from({ length: 256 }, (_, k) => (k * 7) % 100), biome: Uint16Array.from({ length: 256 }, (_, k) => k % 2),
    claim: Uint8Array.from({ length: 256 }, (_, k) => k % 3)
  };
  const back = unpackRegion(packRegion(region))!;
  assert.ok(back);
  assert.equal(back.rx, -3); assert.equal(back.rz, 7); assert.equal(back.stamp, region.stamp);
  assert.deepEqual(back.palette, region.palette);
  for (const field of ["gen", "ground", "wet", "depth", "rough", "tree", "built", "biome", "claim"] as const) {
    assert.deepEqual(Array.from(back[field]), Array.from(region[field]), field);
  }
  assert.equal(unpackRegion("not json"), undefined);
  assert.equal(unpackRegion(JSON.stringify({ v: 1, rx: 1, rz: 1, s: 1, p: [], d: "AAAA" })), undefined);
  const cache = new RegionCache({ get: () => packRegion(region), set: () => undefined }, "x:");
  assert.ok(cache.get(-3, 7, 1_760_000_000));
  assert.equal(cache.get(-3, 7, 1_760_000_001), undefined, "a newer region file invalidates the entry");
  assert.equal(cache.get(0, 0, 1_760_000_000), undefined, "another region is another entry");
});

// ---- the whole project on the stamped path --------------------------------------------------------------------------

function standingBot() {
  const position = { x: 0.5, y: 70, z: 0.5 };
  return { entity: { position } } as never;
}

function stampingHost(world: World, clock: { now: number }, log: { stamps: number[]; notes: string[]; said: string[] }, overrides: Partial<GigaHost> = {}): GigaHost {
  return {
    bot: standingBot(), alive: () => true, now: () => clock.now, zones: () => [HOME], survey: world.survey,
    travel: async () => { throw new Error("the stamped path never walks"); },
    queue: () => { throw new Error("the stamped path never queues a package"); },
    stamp: async (blocks: StampBlock[]) => { log.stamps.push(blocks.length); return { applied: blocks.length, skipped: 0, refused: 0 }; },
    note: s => log.notes.push(s), say: s => log.said.push(s), ...overrides
  };
}

test("from the world map to the last stamped tile: the architect chooses, plans and builds without walking or placing a block", async () => {
  const db = new BotDatabase(":memory:");
  const world = syntheticWorld(4_200);
  const clock = { now: 1_700_000_000_000 };
  const log = { stamps: [] as number[], notes: [] as string[], said: [] as string[] };
  const host = stampingHost(world, clock, log);
  const giga = new GigaBuilder(db, "macro", { ...GIGA_DEFAULTS, scanRadius: 200, macroReach: 3_500, seek: { field: 4, finalists: 2 } });
  const outcomes: string[] = [];
  for (let tick = 0; tick < 900 && !giga.projects().some(p => p.status === "complete" && !p.meta?.leg); tick++) {
    outcomes.push((await giga.step(host, 12))!);
    clock.now += 20_000;
  }
  const project = giga.projects().find(p => !p.meta?.leg)!;
  assert.equal(project.status, "complete", `${outcomes.slice(-5).join()} ${log.notes.slice(-2).join(" | ")}`);
  const meta = project.meta!;
  const planMs = meta.timing!.planned! - project.createdAt, buildMs = meta.timing!.done! - meta.timing!.planned!;
  assert.ok(planMs > 0 && buildMs > 0, "the plan was approved after the founding and the last tile came after the plan");
  assert.ok(planMs >= 3 * buildMs, `planning took ${Math.round(planMs / 60_000)} min and building ${Math.round(buildMs / 60_000)} min: the time goes into the plan`);
  assert.ok(meta.macro && meta.macro.round >= 4, "the site came from the map search");
  assert.ok(rectGap(meta.center[0], meta.center[1], HOME) >= 200, `site ${meta.center}`);
  assert.ok(outcomes.includes("giga-macro-ranked") && outcomes.includes("giga-macro-draft") && outcomes.includes("giga-macro-detail"));
  assert.ok(outcomes.includes("giga-stamped"));
  assert.ok(log.stamps.length >= 8 && meta.stats.blocks === log.stamps.reduce((a, b) => a + b, 0), `${log.stamps.length} stamps placed ${meta.stats.blocks} blocks`);
  assert.equal(meta.stats.partial, 0);
  assert.ok(meta.tiles!.size === STAMP_TILE, "tiles are sized for stamping");
  assert.ok(log.notes.filter(n => /^Runde \d/.test(n)).length >= 6, log.notes.filter(n => n.startsWith("Runde")).join(" | "));
  assert.ok(meta.atelier.round >= 3, "the plan was reconsidered before the first block");

  // The road home is surveyed from afar and stamped, too, leg after leg.
  const planned = (m: ReturnType<typeof giga.projects>[number]) => m.meta?.leg !== undefined;
  for (let tick = 0; tick < 400 && giga.projects().filter(p => planned(p) && p.status === "complete").length < 2; tick++) {
    outcomes.push((await giga.step(host, 12))!);
    clock.now += 20_000;
  }
  const legs = giga.projects().filter(p => planned(p) && p.status === "complete");
  assert.ok(legs.length >= 2, `${legs.length} road legs finished: ${outcomes.slice(-6).join()}`);
  assert.ok(outcomes.includes("giga-leg-planned"));
});

/** A project in the build stage with every tile still to do, for the failure handling of stamps. */
function buildingProject(db: BotDatabase, scope: string) {
  const hf = Heightfield.synthetic({ seed: 5, minX: -180, minZ: -180, width: 360, depth: 360, preset: "hills" });
  const plan = generatePlan(ARCHETYPE_IDS[0]!, { seed: 9, hf, center: [0, 0], radius: 120, kit: "timber_town", name: "Probe", concept: "probe" });
  const fitted = fitPlan(plan, hf);
  const meta = emptyMeta("proj-1", [0, 0], 3);
  Object.assign(meta, { name: "Probe", stage: "build", center: [0, 0], radius: 120, kit: "timber_town" });
  meta.tiles = { ...makeTiles(fitted.raster, STAMP_TILE), order: [] };
  meta.stats.tiles = meta.tiles.state.replace(/s/g, "").length;
  db.putGiga({ id: meta.id, scope, status: "building", name: "Probe", meta: JSON.stringify(meta), plan: packPlan(fitted.plan), terrain: hf.serialize(),
    raster: fitted.raster.serialize(), createdAt: 1, updatedAt: 1 });
  return meta.id;
}

test("a busy server holds a tile back and a refused tile is left partial, while the rest goes on", async () => {
  const db = new BotDatabase(":memory:");
  const id = buildingProject(db, "busy");
  const clock = { now: 1_700_000_000_000 };
  const log = { stamps: [] as number[], notes: [] as string[], said: [] as string[] };
  const replies: Awaited<ReturnType<NonNullable<GigaHost["stamp"]>>>[] = [
    { applied: 0, skipped: 0, refused: 0, failed: "TPS" },
    { applied: 0, skipped: 0, refused: 0, failed: "DENIED", detail: "claimed" }
  ];
  const world = syntheticWorld(1_000);
  let calls = 0;
  const host = stampingHost(world, clock, log, {
    zones: () => [],
    stamp: async blocks => { calls++; log.stamps.push(blocks.length); return replies.shift() ?? { applied: blocks.length, skipped: 0, refused: 0 }; }
  });
  const giga = new GigaBuilder(db, "busy", GIGA_DEFAULTS);
  assert.equal(await giga.step(host, 12), "giga-stamp-wait", "TPS: wait and try again");
  assert.equal(calls, 1);
  const held = parseMeta(db.getGiga(id)!.meta);
  assert.ok(held.current && held.current.retryAt! > clock.now, "the tile is held back");
  assert.equal(await giga.step(host, 12), "giga-stamp-wait");
  assert.equal(calls, 1, "no request while the hold lasts");
  clock.now += 30_000;
  assert.equal(await giga.step(host, 12), "giga-stamped", "denied tile is skipped, the following ones are built");
  const after = parseMeta(db.getGiga(id)!.meta);
  assert.equal(after.stats.partial, 1);
  assert.ok(after.tiles!.state.includes("p") && after.tiles!.state.includes("d"));
  assert.ok(log.notes.some(n => n.includes("abgelehnt (DENIED)")));
  assert.equal(after.current, undefined);
});

test("a bridge that does not know stamps makes the architect fall back to the walking builder for a while", async () => {
  const db = new BotDatabase(":memory:");
  const id = buildingProject(db, "old");
  const clock = { now: 1_700_000_000_000 };
  const log = { stamps: [] as number[], notes: [] as string[], said: [] as string[] };
  let asked = 0;
  const host = stampingHost(syntheticWorld(1_000), clock, log, {
    zones: () => [],
    stamp: async () => { asked++; return { applied: 0, skipped: 0, refused: 0, failed: "INTERNAL", detail: "Unsupported request" }; },
    // The walking path needs a bot that can see blocks; a refusal to hop is enough to prove it was taken.
    travel: async () => "failed"
  });
  const giga = new GigaBuilder(db, "old", GIGA_DEFAULTS);
  assert.equal(await giga.step(host, 12), "giga-stamp-wait");
  assert.equal(await giga.step(host, 12), "giga-stamp-wait", "the hold runs out first");
  clock.now += 10_000;
  assert.equal(await giga.step(host, 12), "giga-stamp-unsupported");
  assert.equal(asked, 2);
  assert.ok(log.notes.some(n => n.includes("von Hand")));
  clock.now += 10_000;
  const next = await giga.step(host, 12);
  assert.ok(next === "giga-travel" || next === "giga-error" || next === "giga-unloaded", `the walking builder took over: ${next}`);
  assert.equal(asked, 2, "no more stamps while the fallback lasts");
  assert.equal(parseMeta(db.getGiga(id)!.meta).stats.blocks, 0);
});

test("a tile the bridge turns away says why, in the log and in the chronicle", async t => {
  const db = new BotDatabase(":memory:");
  const id = buildingProject(db, "why");
  const clock = { now: 1_700_000_000_000 };
  const log = { stamps: [] as number[], notes: [] as string[], said: [] as string[] };
  const lines: string[] = [];
  t.mock.method(console, "info", (line: unknown) => { lines.push(String(line)); });
  let first = true;
  const host = stampingHost(syntheticWorld(1_000), clock, log, {
    zones: () => [],
    stamp: async blocks => {
      if (first) { first = false; return { applied: 0, skipped: 0, refused: 0, failed: "DENIED", detail: "A stamp block is not in the configured safe allowlist" }; }
      return { applied: blocks.length, skipped: 0, refused: 0 };
    }
  });
  const giga = new GigaBuilder(db, "why", GIGA_DEFAULTS);
  assert.equal(await giga.step(host, 12), "giga-stamped");
  assert.ok(lines.includes("Architect gigabuild stamp failed (DENIED)"), "the existing line stays as it is");
  assert.ok(lines.includes("Architect gigabuild stamp denied (allowlist)"), lines.join(" | "));
  assert.ok(log.notes.some(n => n.includes("abgelehnt (DENIED)") && n.includes("Grund: A stamp block is not in the configured safe allowlist")));
  assert.equal(parseMeta(db.getGiga(id)!.meta).stats.partial, 1);
});

/** A finished project with `holes` tiles left partial, and a road leg that starts inside it, as a gigabuild leaves them. */
function completedWithHoles(db: BotDatabase, scope: string, holes: number, kit?: string) {
  const id = buildingProject(db, scope);
  const row = db.getGiga(id)!;
  const meta = parseMeta(row.meta);
  const state = [...meta.tiles!.state].map(c => c === "." ? "d" : c);
  const open = state.flatMap((c, i) => c === "d" ? [i] : []);
  for (const i of open.slice(0, holes)) state[i] = "p";
  meta.tiles = { ...meta.tiles!, state: state.join("") };
  meta.stage = "done"; meta.stats.partial = holes; meta.stats.blocks = 5_000;
  if (kit) meta.kit = kit;
  db.putGiga({ ...row, status: "complete", meta: JSON.stringify(meta), updatedAt: 2 });
  const road = emptyMeta("road-1", [0, 0], 4);
  Object.assign(road, { name: "Fernweg 1 von Probe", stage: "done", center: [70, 0], archetype: "fernweg", leg: { to: [900, 0], parent: id, ordinal: 1, kit: "timber_town" } });
  db.putGiga({ id: road.id, scope, status: "complete", name: road.name, meta: JSON.stringify(road), plan: "", terrain: "", raster: "", createdAt: 3, updatedAt: 3 });
  db.setArchitectMeta(`${scope}gigaNext`, "1800000000000");
  return id;
}

test("tiles the bridge had turned away are laid again, once, and the project closes without starting anything new", async () => {
  const db = new BotDatabase(":memory:");
  // Nine holes: some tile of the second pass would take the count to a multiple of eight, which is announced in the first pass.
  const id = completedWithHoles(db, "mend", 9);
  const clock = { now: 1_700_000_000_000 };
  const log = { stamps: [] as number[], notes: [] as string[], said: [] as string[] };
  const host = stampingHost(syntheticWorld(1_000), clock, log, { zones: () => [] });
  const giga = new GigaBuilder(db, "mend", GIGA_DEFAULTS);
  assert.equal(giga.want({ works: 12, now: clock.now }).active, false, "nothing is reopened for a bridge that cannot stamp");
  assert.equal(giga.want({ works: 12, now: clock.now, stamping: true }).active, true, "the nine tiles are on the list again");
  assert.equal(db.getGiga(id)!.status, "building");
  const outcomes: string[] = [];
  for (let tick = 0; tick < 8 && db.getGiga(id)!.status !== "complete"; tick++) { outcomes.push((await giga.step(host, 12))!); clock.now += 5_000; }
  assert.deepEqual(outcomes, ["giga-stamped", "giga-stamped", "giga-stamped", "giga-mended"]);
  assert.equal(log.stamps.length, 9, "only the nine tiles are stamped");
  const meta = parseMeta(db.getGiga(id)!.meta);
  assert.ok(meta.mended && meta.mended > 0);
  assert.equal(meta.stats.partial, 0);
  assert.ok(!meta.tiles!.state.includes("p") && !meta.tiles!.state.includes("."));
  assert.equal(meta.stats.blocks, 5_000 + log.stamps.reduce((a, b) => a + b, 0));
  assert.equal(giga.projects().filter(p => p.meta?.leg).length, 1, "no second road is started");
  assert.equal(db.getArchitectMeta("mendgigaNext"), "1800000000000", "the rest before the next project is not restarted");
  assert.equal(giga.lessons().history.length, 0, "the project is not entered into the lessons twice");
  assert.ok(log.notes.some(n => n.includes("nachgebessert")) && log.said.length === 0);
  assert.equal(giga.want({ works: 12, now: clock.now, stamping: true }).active, false, "a project is mended only once");
});

test("a tile that is turned away again stays partial and is not retried for ever", async () => {
  const db = new BotDatabase(":memory:");
  const id = completedWithHoles(db, "again", 2);
  const clock = { now: 1_700_000_000_000 };
  const log = { stamps: [] as number[], notes: [] as string[], said: [] as string[] };
  const host = stampingHost(syntheticWorld(1_000), clock, log, {
    zones: () => [],
    stamp: async () => { log.stamps.push(1); return { applied: 0, skipped: 0, refused: 0, failed: "DENIED", detail: "A stamp block is not in the configured safe allowlist" }; }
  });
  const giga = new GigaBuilder(db, "again", GIGA_DEFAULTS);
  assert.equal(giga.want({ works: 12, now: clock.now, stamping: true }).active, true);
  for (let tick = 0; tick < 6 && db.getGiga(id)!.status !== "complete"; tick++) { await giga.step(host, 12); clock.now += 5_000; }
  const meta = parseMeta(db.getGiga(id)!.meta);
  assert.equal(db.getGiga(id)!.status, "complete");
  assert.equal(log.stamps.length, 2);
  assert.equal(meta.stats.partial, 2);
  assert.equal(meta.tiles!.state.split("p").length - 1, 2);
  assert.equal(giga.want({ works: 12, now: clock.now, stamping: true }).active, false);
});

test("a finished project whose style does not fit its ground is not extended", async () => {
  const db = new BotDatabase(":memory:");
  const id = completedWithHoles(db, "style", 2, "sunlit_sandstone");
  const giga = new GigaBuilder(db, "style", GIGA_DEFAULTS);
  assert.equal(giga.want({ works: 12, now: 1_700_000_000_000, stamping: true }).active, false, "sandstone on green land is left as it is");
  assert.equal(db.getGiga(id)!.status, "complete");
  assert.equal(parseMeta(db.getGiga(id)!.meta).mended, undefined);
});

// ---- the road home around what it cannot cross ---------------------------------------------------------------------

/** A road stretch from `from` toward `to` that waits to be planned. */
function legProject(db: BotDatabase, scope: string, from: [number, number], to: [number, number]) {
  const meta = emptyMeta(`leg-${scope}`, to, 9);
  Object.assign(meta, { name: "Fernweg 1 von Probe", archetype: "fernweg", center: from, kit: "timber_town" });
  meta.leg = { to, parent: "none", ordinal: 1, kit: "timber_town" };
  db.putGiga({ id: meta.id, scope, status: "scouting", name: meta.name, meta: JSON.stringify(meta), plan: "", terrain: "", raster: "", createdAt: 1, updatedAt: 1 });
  return meta.id;
}

test("a road that meets water too wide to bridge goes around it and ends closer to home", async t => {
  const lines: string[] = [];
  t.mock.method(console, "info", (line: unknown) => { lines.push(String(line)); });
  // A lake of 195 blocks radius touches the start and lies right across the way east.
  const lake = (x: number, z: number): Column => Math.hypot(x - 200, z) < 195
    ? { ground: 57, water: SEA_LEVEL - 1, biome: "minecraft:river", canopy: 0 }
    : { ground: 70, biome: "minecraft:plains", canopy: 0 };
  const db = new BotDatabase(":memory:");
  const id = legProject(db, "lake", [0, 0], [3_000, 0]);
  const world = syntheticWorld(10_000, { ground: lake });
  const clock = { now: 1_700_000_000_000 };
  const log = { stamps: [] as number[], notes: [] as string[], said: [] as string[] };
  const giga = new GigaBuilder(db, "lake", GIGA_DEFAULTS);
  assert.equal(await giga.step(stampingHost(world, clock, log), 12), "giga-leg-planned");
  assert.equal(world.survey.calls.columns, 2, "the corridor ahead, then the ground to the sides");
  assert.ok(lines.includes("Architect gigabuild leg route (around)"), lines.join(" | "));
  const meta = parseMeta(db.getGiga(id)!.meta);
  const end = meta.leg!.end!;
  assert.equal(lake(end[0], end[1]).water, undefined, `the stretch ends on dry land: ${end}`);
  assert.ok(Math.hypot(3_000 - end[0], end[1]) <= 3_000 - LEG_PROGRESS, "and closer to home");
  const lane = unpackPlan(db.getGiga(id)!.plan).elements.find(e => e.type === "road") as unknown as { path: [number, number][] };
  assert.ok(lane.path.length >= 2);
  for (let i = 1; i < lane.path.length; i++) {
    const [ax, az] = lane.path[i - 1]!, [bx, bz] = lane.path[i]!;
    const steps = Math.ceil(Math.hypot(bx - ax, bz - az) / 2);
    for (let s = 0; s <= steps; s++) {
      const x = ax + (bx - ax) * s / steps, z = az + (bz - az) * s / steps;
      assert.ok(Math.hypot(x - 200, z) >= 190, `the lane keeps to the shore at ${Math.round(x)},${Math.round(z)}`);
    }
  }
});

test("a road with no way out is given up for a stated reason, after the sides were tried", async t => {
  const lines: string[] = [];
  t.mock.method(console, "info", (line: unknown) => { lines.push(String(line)); });
  // The start lies in a pit whose walls are far too steep to walk or to lay a road up.
  const pit = (x: number, z: number): Column => ({ ground: Math.hypot(x, z) < 25 ? 70 : 140, biome: "minecraft:plains", canopy: 0 });
  const db = new BotDatabase(":memory:");
  const id = legProject(db, "pit", [0, 0], [3_000, 0]);
  const world = syntheticWorld(10_000, { ground: pit });
  const clock = { now: 1_700_000_000_000 };
  const log = { stamps: [] as number[], notes: [] as string[], said: [] as string[] };
  const giga = new GigaBuilder(db, "pit", GIGA_DEFAULTS);
  assert.equal(await giga.step(stampingHost(world, clock, log), 12), "giga-abandoned");
  assert.equal(world.survey.calls.columns, 2);
  assert.ok(lines.includes("Architect gigabuild abandon reason (leg-route)"), lines.join(" | "));
  assert.equal(db.getGiga(id)!.status, "abandoned");
  assert.ok(log.notes.some(n => n.includes("Kein gangbarer Weg")));
  const leg = parseMeta(db.getGiga(id)!.meta).leg!;
  assert.equal(leg.why, "none", "no relaxing of water or slope helps from inside a pit");
  assert.equal(leg.wet, false);
  assert.ok(lines.includes("Architect gigabuild leg blocked (none)"), lines.join(" | "));
});

test("water too wide for the usual bridge is crossed by one long viaduct to the far shore, not given up", async t => {
  const lines: string[] = [];
  t.mock.method(console, "info", (line: unknown) => { lines.push(String(line)); });
  // A channel 70 blocks wide cuts the land from north to south: no way around, and wider than any ordinary bridge.
  const channel = (x: number, _z: number): Column => x > 40 && x < 110
    ? { ground: 57, water: SEA_LEVEL - 1, biome: "minecraft:river", canopy: 0 }
    : { ground: 70, biome: "minecraft:plains", canopy: 0 };
  const db = new BotDatabase(":memory:");
  const id = legProject(db, "viaduct", [0, 0], [3_000, 0]);
  const world = syntheticWorld(10_000, { ground: channel });
  const clock = { now: 1_700_000_000_000 };
  const log = { stamps: [] as number[], notes: [] as string[], said: [] as string[] };
  const placed: StampBlock[] = [];
  const host = stampingHost(world, clock, log, { stamp: async blocks => { placed.push(...blocks); return { applied: blocks.length, skipped: 0, refused: 0 }; } });
  const giga = new GigaBuilder(db, "viaduct", GIGA_DEFAULTS);
  const earlier = parseMeta(db.getGiga(id)!.meta);
  earlier.leg!.why = "water"; earlier.leg!.wet = true;
  db.setGigaMeta(id, "scouting", JSON.stringify(earlier), 1);
  assert.equal(await giga.step(host, 12), "giga-leg-planned");
  assert.equal(world.survey.calls.columns, 1, "the ground ahead was enough: nothing was looked for at the sides");
  assert.ok(lines.includes("Architect gigabuild leg route (viaduct)"), lines.join(" | "));
  const meta = parseMeta(db.getGiga(id)!.meta);
  assert.equal(meta.leg!.why, undefined, "the reason an earlier try failed is gone once the road is planned");
  assert.equal(meta.leg!.wet, undefined);
  const end = meta.leg!.end!;
  assert.equal(channel(end[0], end[1]).water, undefined, `the stretch lands on dry ground: ${end}`);
  assert.ok(end[0] >= 110, `beyond the channel: ${end}`);
  assert.ok(Math.hypot(3_000 - end[0], end[1]) <= 3_000 - LEG_PROGRESS);

  for (let n = 0; n < 40 && db.getGiga(id)!.status !== "complete"; n++) { await giga.step(host, 12); clock.now += 20_000; }
  assert.equal(db.getGiga(id)!.status, "complete", `the stretch was built: ${log.notes.slice(-2).join(" | ")}`);
  const surface = SEA_LEVEL - 1;
  const inChannel = placed.filter(b => b.position[0] > 40 && b.position[0] < 110 && !b.state.endsWith(":air") && !b.state.endsWith(":water"));
  assert.ok(inChannel.some(b => b.position[1] > surface), "a deck stands above the water");
  assert.ok(inChannel.some(b => b.position[1] < surface - 2), "and supports reach down into it");
});

test("a road that is given up says what stopped it: water too wide for any bridge, on an island", async t => {
  t.mock.method(console, "info", () => undefined);
  // The start is a small island in a sea far wider than a viaduct can span, so every landing is wet.
  const island = (x: number, z: number): Column => Math.hypot(x, z) < 30
    ? { ground: 70, biome: "minecraft:plains", canopy: 0 }
    : { ground: 40, water: SEA_LEVEL - 1, biome: "minecraft:ocean", canopy: 0 };
  const db = new BotDatabase(":memory:");
  const id = legProject(db, "island", [0, 0], [3_000, 0]);
  const world = syntheticWorld(10_000, { ground: island });
  const clock = { now: 1_700_000_000_000 };
  const log = { stamps: [] as number[], notes: [] as string[], said: [] as string[] };
  const giga = new GigaBuilder(db, "island", GIGA_DEFAULTS);
  assert.equal(await giga.step(stampingHost(world, clock, log), 12), "giga-abandoned");
  const leg = parseMeta(db.getGiga(id)!.meta).leg!;
  assert.equal(leg.why, "water");
  assert.equal(leg.wet, false, "the island itself is dry");
});

test("the fall-back ends of a road stretch lie to the sides or nearer, never repeat the direct ones and always bring it closer to home", () => {
  const from: [number, number] = [0, 0], to: [number, number] = [3_000, 0];
  const direct = legEnds(from, to, [0, 0.35, -0.35, 0.7, -0.7], [150]);
  assert.equal(direct.length, 5);
  assert.deepEqual(direct[0], [150, 0]);
  const ends = legFallbackEnds(from, to, 150);
  const left = ends.map(e => Math.hypot(e[0] - to[0], e[1] - to[1]));
  assert.ok(ends.length >= 10, `${ends.length} ends`);
  assert.ok(left.every(l => l <= 3_000 - LEG_PROGRESS), "every end is closer to home by the set margin");
  assert.deepEqual([...left].sort((a, b) => a - b), left, "the end nearest to home comes first");
  assert.ok(!ends.some(e => direct.some(d => d[0] === e[0] && d[1] === e[1])), "what was tried at full reach is not tried again");
  assert.ok(ends.some(e => Math.abs(Math.atan2(e[1], e[0])) > 1.2), "some end lies well off the line");
  assert.ok(ends.some(e => Math.hypot(e[0], e[1]) < 100), "and some lie nearer than the full reach");
  // Near the goal the sideways steps no longer help and are dropped.
  for (const e of legFallbackEnds([0, 0], [80, 0], 80)) assert.ok(Math.hypot(e[0] - 80, e[1]) <= 80 - LEG_PROGRESS, `${e}`);
});

/** `world` with a survey that refuses the next requests with the given codes before it answers again. */
function refusing(world: World, codes: string[]) {
  const answer = world.survey.columns.bind(world.survey);
  const asked = { n: 0 };
  world.survey.columns = async (hf, area, step) => {
    asked.n++;
    const code = codes.shift();
    if (code) throw new WorldQueryError(code, `world.columns: ${code}`);
    return answer(hf, area, step);
  };
  return { world, asked };
}

const PLAINS = (): Column => ({ ground: 70, biome: "minecraft:plains", canopy: 0 });

test("a busy server holds a road stretch for a moment, and the bot does not walk to a start beyond its chunks", async t => {
  const lines: string[] = [];
  t.mock.method(console, "info", (line: unknown) => { lines.push(String(line)); });
  const db = new BotDatabase(":memory:");
  const id = legProject(db, "busy", [0, 0], [3_000, 0]);
  const { world, asked } = refusing(syntheticWorld(10_000, { ground: PLAINS }), ["LIMIT", "TIMEOUT"]);
  const clock = { now: 1_700_000_000_000 };
  const log = { stamps: [] as number[], notes: [] as string[], said: [] as string[] };
  // The stamping host throws when asked to travel: a stretch that walks would fail this test.
  const host = stampingHost(world, clock, log);
  const giga = new GigaBuilder(db, "busy", GIGA_DEFAULTS);
  assert.equal(await giga.step(host, 12), "giga-leg-wait");
  assert.equal(await giga.step(host, 12), "giga-leg-wait", "while the hold lasts nothing is asked");
  assert.equal(asked.n, 1);
  clock.now += 61_000;
  assert.equal(await giga.step(host, 12), "giga-leg-wait", "a second refusal holds it again");
  assert.equal(asked.n, 2);
  clock.now += 61_000;
  assert.equal(await giga.step(host, 12), "giga-leg-planned");
  assert.equal(db.getGiga(id)!.status, "building");
  assert.ok(lines.includes("Architect gigabuild leg survey busy (LIMIT)") && lines.includes("Architect gigabuild leg survey busy (TIMEOUT)"), lines.join(" | "));
  assert.ok(!lines.some(l => l.includes("abandon")));
});

test("a road stretch that the server keeps refusing is given up after half an hour of waiting", async t => {
  const lines: string[] = [];
  t.mock.method(console, "info", (line: unknown) => { lines.push(String(line)); });
  const db = new BotDatabase(":memory:");
  const id = legProject(db, "refused", [0, 0], [3_000, 0]);
  const { world, asked } = refusing(syntheticWorld(10_000, { ground: PLAINS }), Array<string>(100).fill("LIMIT"));
  const clock = { now: 1_700_000_000_000 };
  const log = { stamps: [] as number[], notes: [] as string[], said: [] as string[] };
  const host = stampingHost(world, clock, log);
  const giga = new GigaBuilder(db, "refused", GIGA_DEFAULTS);
  const outcomes: string[] = [];
  for (let i = 0; i < 31; i++) { outcomes.push((await giga.step(host, 12))!); clock.now += 61_000; }
  assert.deepEqual(outcomes.slice(0, 30), Array(30).fill("giga-leg-wait"));
  assert.equal(outcomes[30], "giga-abandoned");
  assert.equal(asked.n, 31);
  assert.ok(lines.includes("Architect gigabuild abandon reason (errors)"), lines.slice(-3).join(" | "));
  assert.equal(db.getGiga(id)!.status, "abandoned");
});

test("a bridge that does not know the survey still sends a road stretch walking, which ends it when the start is out of reach", async t => {
  const lines: string[] = [];
  t.mock.method(console, "info", (line: unknown) => { lines.push(String(line)); });
  t.mock.method(console, "warn", () => undefined);
  const db = new BotDatabase(":memory:");
  const id = legProject(db, "old", [1_000, 0], [4_000, 0]);
  const { world } = refusing(syntheticWorld(10_000, { ground: PLAINS }), ["INTERNAL"]);
  const clock = { now: 1_700_000_000_000 };
  const log = { stamps: [] as number[], notes: [] as string[], said: [] as string[] };
  const host = stampingHost(world, clock, log, { travel: async () => "failed" });
  const giga = new GigaBuilder(db, "old", GIGA_DEFAULTS);
  assert.equal(await giga.step(host, 12), "giga-leg-survey-failed");
  const outcomes: string[] = [];
  for (let i = 0; i < 6; i++) { clock.now += 5_000; outcomes.push((await giga.step(host, 12))!); }
  assert.deepEqual(outcomes, ["giga-leg-travel", "giga-leg-travel", "giga-leg-travel", "giga-leg-travel", "giga-leg-travel", "giga-abandoned"]);
  assert.ok(lines.includes("Architect gigabuild abandon reason (leg-start)"));
  assert.equal(db.getGiga(id)!.status, "abandoned");
});

/** A road stretch the builder gave up on, with the leg fields that decide whether it is tried again. */
function abandonedLeg(db: BotDatabase, scope: string, name: string, leg: Partial<NonNullable<GigaMeta["leg"]>>) {
  const meta = emptyMeta(`leg-${name}`, [3_000, 0], 9);
  Object.assign(meta, { name: `Fernweg ${name}`, archetype: "fernweg", center: [0, 0], kit: "timber_town", stage: "done" });
  meta.leg = { to: [3_000, 0], parent: "none", ordinal: 1, kit: "timber_town", ...leg };
  db.putGiga({ id: meta.id, scope, status: "abandoned", name: meta.name, meta: JSON.stringify(meta), plan: "", terrain: "", raster: "", createdAt: 1, updatedAt: 2 });
  return meta.id;
}

test("a road stretch that gave up before it was planned is tried once more, and only once", async () => {
  const db = new BotDatabase(":memory:");
  const unplanned = abandonedLeg(db, "second", "unplanned", {});
  const planned = abandonedLeg(db, "second", "planned", { end: [150, 0] });
  const retried = abandonedLeg(db, "second", "retried", { retried: 1_600_000_000_000, router: ROUTER_VERSION });
  const clock = { now: 1_700_000_000_000 };
  const log = { stamps: [] as number[], notes: [] as string[], said: [] as string[] };
  const giga = new GigaBuilder(db, "second", GIGA_DEFAULTS);
  assert.equal(giga.want({ works: 12, now: clock.now }).active, false, "not without a bridge that can stamp");
  assert.equal(giga.want({ works: 12, now: clock.now, stamping: true }).active, true);
  const row = db.getGiga(unplanned)!, meta = parseMeta(row.meta);
  assert.equal(row.status, "scouting");
  assert.equal(meta.stage, "scout");
  assert.equal(meta.leg!.retried, clock.now);
  assert.equal(meta.leg!.router, ROUTER_VERSION, "and the router that made the try is noted");
  assert.equal(db.getGiga(planned)!.status, "abandoned", "a stretch that was planned stays as it is");
  assert.equal(db.getGiga(retried)!.status, "abandoned", "so does one that has had its second try");
  assert.equal(await giga.step(stampingHost(syntheticWorld(10_000, { ground: PLAINS }), clock, log), 12), "giga-leg-planned");
  assert.equal(db.getGiga(unplanned)!.status, "building");

  // The same stretch gives up again: it is not opened a third time, not even by a fresh process.
  const again = parseMeta(db.getGiga(unplanned)!.meta);
  again.stage = "done"; again.leg!.end = undefined;
  db.setGigaMeta(unplanned, "abandoned", JSON.stringify(again), clock.now + 1);
  const fresh = new GigaBuilder(db, "second", GIGA_DEFAULTS);
  assert.equal(fresh.want({ works: 12, now: clock.now + 2, stamping: true }).active, false);
  for (const id of [unplanned, planned, retried]) assert.equal(db.getGiga(id)!.status, "abandoned");
});

test("a road stretch whose second try was made with an older router gets one more, and one tried with this router does not", async () => {
  const db = new BotDatabase(":memory:");
  const older = abandonedLeg(db, "router", "older", { retried: 1_600_000_000_000 });
  const stale = abandonedLeg(db, "router", "stale", { retried: 1_600_000_000_000, router: ROUTER_VERSION - 1 });
  const current = abandonedLeg(db, "router", "current", { retried: 1_600_000_000_000, router: ROUTER_VERSION });
  const now = 1_700_000_000_000;
  const reopened: string[] = [];
  for (let round = 0; round < 3; round++) {
    const giga = new GigaBuilder(db, "router", GIGA_DEFAULTS);
    const active = giga.want({ works: 12, now: now + round * 10, stamping: true }).active;
    const head = [older, stale, current].find(id => db.getGiga(id)!.status === "scouting");
    if (!active || !head) break;
    reopened.push(head);
    const meta = parseMeta(db.getGiga(head)!.meta);
    assert.equal(meta.leg!.router, ROUTER_VERSION, "the try is noted with the router that made it");
    assert.equal(meta.leg!.retried, now + round * 10);
    // It gives up again unplanned.
    db.setGigaMeta(head, "abandoned", JSON.stringify({ ...meta, stage: "done" }), now + round * 10 + 1);
  }
  assert.deepEqual([...reopened].sort(), [older, stale].sort(), "each of the two older tries is opened once");
  assert.equal(db.getGiga(current)!.status, "abandoned", "a stretch tried with this router is left alone");
  const fresh = new GigaBuilder(db, "router", GIGA_DEFAULTS);
  assert.equal(fresh.want({ works: 12, now: now + 1_000, stamping: true }).active, false, "and none is opened again, not even by a fresh process");
});

test("the live map shows the candidates of the search, then the chosen site, in a form the atlas accepts", () => {
  const db = new BotDatabase(":memory:");
  const meta = emptyMeta("proj-map", [0, 0], 3);
  const pick = (x: number, z: number, total: number) => ({ x, z, macro: total, family: "plains", biome: "minecraft:windswept_forest", notes: ["flaches Land, Fluss in der Nähe"],
    at: [x + 40, z - 20] as [number, number], site: total, archetype: "citadel_city", total });
  Object.assign(meta, { name: "Probe", stage: "scout", radius: 250 });
  meta.macro = { phase: "refine", round: 2, field: [pick(1500, 900, 0.74), pick(-2100, 300, 0.61)], cursor: 0, slice: 0, loaded: 4, wanted: 8, pregens: 0, restarts: 0 };
  db.putGiga({ id: meta.id, scope: "map", status: "scouting", name: "Probe", meta: JSON.stringify(meta), plan: "", terrain: "", raster: "", createdAt: 1, updatedAt: 1 });
  const giga = new GigaBuilder(db, "map", GIGA_DEFAULTS);

  const candidates = giga.footprints();
  assert.deepEqual(candidates.map(f => f.kind), ["design", "design"]);
  assert.ok(candidates[0]!.title!.startsWith("Kandidat 1: windswept forest"));
  assert.match(candidates[0]!.story!, /Runde 2 der Standortsuche/);
  const onMap = (items: typeof candidates) => AtlasDocumentSchema.parse(buildAtlas({ world: "world", settlement: "Probe", constructs: items, regions: [], chronicle: [] }));
  assert.ok(onMap(candidates).sets.some(set => set.markers.length >= 2), "the atlas builder accepts the candidates");

  Object.assign(meta, { stage: "revise", center: [1540, 880], concept: "Eine Burgstadt am Fluss." });
  db.putGiga({ id: meta.id, scope: "map", status: "planning", name: "Probe", meta: JSON.stringify(meta), plan: "", terrain: "", raster: "", createdAt: 1, updatedAt: 2 });
  const planned = giga.footprints();
  assert.equal(planned.length, 1);
  assert.equal(planned[0]!.kind, "design");
  assert.match(planned[0]!.story!, /Gewählter Platz/);
  assert.ok(onMap(planned).sets.length >= 1);

  Object.assign(meta, { stage: "build" });
  db.putGiga({ id: meta.id, scope: "map", status: "building", name: "Probe", meta: JSON.stringify(meta), plan: "", terrain: "", raster: "", createdAt: 1, updatedAt: 3 });
  assert.equal(giga.footprints()[0]!.kind, "giga", "a project under construction is a Großprojekt as before");
});
