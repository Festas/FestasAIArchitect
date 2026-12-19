import test from "node:test";
import assert from "node:assert/strict";
import { MACRO_CELL, MACRO_FLAG, MACRO_REGION_CELLS, MacroMap, describeMacro, frontierSpots, rankMacroSites, type Exclusion, type MacroCandidate, type MacroCell, type MacroRankOptions } from "./macro.js";
import { compatibleKits, dominantFamily, kitFit } from "./biome.js";
import { fbm, smoothstep } from "./noise.js";
import type { V2 } from "./geo.js";

interface CellSample { gen: number; ground: number; wet: number; depth: number; rough: number; tree: number; built: number; biome: string; claim: number }
type SampleFn = (cx: number, cz: number) => CellSample;

const R = 260, HOME: V2 = [0, 0];
const MEADOW = { minX: 450, minZ: -50, maxX: 1350, maxZ: 900 };
const DESERT = { minX: -800, minZ: 900, maxX: 400, maxZ: 1950 };
const TOWN = { minX: -160, minZ: -160, maxX: 160, maxZ: 160 };
const PEAK: V2 = [350, -350], PEAK_RADIUS = 420;
const EXCLUSION: Exclusion = { minX: -200, minZ: -200, maxX: 200, maxZ: 200, reason: "Bestandsstadt" };

const inside = (x: number, z: number, r: { minX: number; minZ: number; maxX: number; maxZ: number }, feather: number) =>
  smoothstep(0, feather, Math.min(x - r.minX, r.maxX - x, z - r.minZ, r.maxZ - z));

/** Ground height of the synthetic world: rugged forest hills with an ocean in the west, a steep snowy peak, a flat meadow, a rolling desert and a flat town terrace. */
function heightAt(x: number, z: number): number {
  let h = 125 + 150 * (fbm(11, x, z, 180, 3) - 0.5);
  const dPeak = Math.hypot(x - PEAK[0], z - PEAK[1]);
  if (dPeak < PEAK_RADIUS) h += (85 + 200 * (1 - dPeak / PEAK_RADIUS) ** 1.2 - h) * smoothstep(PEAK_RADIUS, PEAK_RADIUS * 0.8, dPeak);
  const shore = 63 + (x + 1000) / 10, wOcean = smoothstep(-800, -1000, x);
  h += (shore - h) * wOcean;
  h += (68 + 1.2 * Math.sin(x / 90) + 1.5 * Math.cos(z / 70) - h) * inside(x, z, MEADOW, 120);
  h += (96 + 16 * Math.sin(x / 50 + z / 130) + 6 * Math.cos(z / 45) - h) * inside(x, z, DESERT, 120);
  h += (70 - h) * inside(x, z, TOWN, 60);
  return h;
}

function makeCell(cx: number, cz: number): CellSample {
  const x0 = cx * MACRO_CELL, z0 = cz * MACRO_CELL, xc = x0 + MACRO_CELL / 2, zc = z0 + MACRO_CELL / 2;
  let lo = Infinity, hi = -Infinity, under = 0, deepest = 0;
  for (let j = 0; j < 4; j++) {
    for (let i = 0; i < 4; i++) {
      const h = heightAt(x0 + i * 8 + 4, z0 + j * 8 + 4);
      lo = Math.min(lo, h); hi = Math.max(hi, h);
      if (h < 63) { under++; deepest = Math.max(deepest, 63 - h); }
    }
  }
  const h = heightAt(xc, zc), wet = Math.round(under / 16 * 100);
  const meadow = inside(xc, zc, MEADOW, 60) > 0.5, desert = inside(xc, zc, DESERT, 60) > 0.5, town = inside(xc, zc, TOWN, 30) > 0.5;
  const peak = Math.hypot(xc - PEAK[0], zc - PEAK[1]) < PEAK_RADIUS * 0.9;
  const forest = fbm(5, xc, zc, 300, 2) > 0.62 ? "minecraft:dark_forest" : "minecraft:forest";
  let biome = forest, tree = 55 + Math.round(30 * fbm(9, xc, zc, 90, 2));
  if (h < 63 - 3) { biome = h < 45 ? "minecraft:deep_ocean" : "minecraft:ocean"; tree = 0; }
  else if (wet > 0 || (h < 66 && xc < -900)) { biome = "minecraft:beach"; tree = 0; }
  else if (town) { biome = "minecraft:plains"; tree = 4; }
  else if (peak) { biome = h > 190 ? "minecraft:jagged_peaks" : "minecraft:snowy_slopes"; tree = 0; }
  else if (meadow) { biome = fbm(2, xc, zc, 200, 2) > 0.6 ? "minecraft:sunflower_plains" : "minecraft:plains"; tree = 3; }
  else if (desert) { biome = "minecraft:desert"; tree = 0; }
  return { gen: 1, ground: Math.round(h), wet, depth: Math.round(deepest), rough: Math.round(hi - lo), tree, built: town ? 40 + (cx * 7 + cz * 13 & 31) + 18 : 0, biome, claim: 0 };
}

const baseCache = new Map<string, CellSample>();
const baseCell: SampleFn = (cx, cz) => {
  const key = `${cx},${cz}`;
  let c = baseCache.get(key);
  if (!c) { c = makeCell(cx, cz); baseCache.set(key, c); }
  return c;
};

type RegionArrays = {
  rx: number; rz: number; stamp: number; palette: string[];
  gen: number[]; ground: number[]; wet: number[]; depth: number[]; rough: number[]; tree: number[]; built: number[]; biome: number[]; claim: number[];
};

function regionOf(sample: SampleFn, rx: number, rz: number): RegionArrays {
  const n = MACRO_REGION_CELLS * MACRO_REGION_CELLS, palette: string[] = [], index = new Map<string, number>();
  const r: RegionArrays = { rx, rz, stamp: 1, palette, gen: [], ground: [], wet: [], depth: [], rough: [], tree: [], built: [], biome: [], claim: [] };
  for (let k = 0; k < n; k++) {
    const s = sample(rx * MACRO_REGION_CELLS + (k % MACRO_REGION_CELLS), rz * MACRO_REGION_CELLS + Math.floor(k / MACRO_REGION_CELLS));
    let b = index.get(s.biome);
    if (b === undefined) { b = palette.length; palette.push(s.biome); index.set(s.biome, b); }
    r.gen.push(s.gen); r.ground.push(s.ground); r.wet.push(s.wet); r.depth.push(s.depth); r.rough.push(s.rough); r.tree.push(s.tree); r.built.push(s.built); r.biome.push(b); r.claim.push(s.claim);
  }
  return r;
}

function buildMap(sample: SampleFn, rxs: readonly number[], rzs: readonly number[]): MacroMap {
  const map = new MacroMap();
  for (const rz of rzs) for (const rx of rxs) map.addRegion(regionOf(sample, rx, rz));
  return map;
}

const AXIS = [-3, -2, -1, 0, 1, 2, 3];
const world = (sample: SampleFn = baseCell) => buildMap(sample, AXIS, AXIS);
const opts = (extra: Partial<MacroRankOptions> = {}): MacroRankOptions => ({ home: HOME, radius: R, minDistance: 350, maxDistance: 2600, exclusions: [EXCLUSION], seed: 1, count: 8, ...extra });

/** Flat treeless plains everywhere, so only the rule under test tells the sites apart. */
function flatWorld(tweak?: (cx: number, cz: number, c: CellSample) => void, rxs: readonly number[] = AXIS, rzs: readonly number[] = AXIS): MacroMap {
  return buildMap((cx, cz) => {
    const c: CellSample = { gen: 1, ground: 68, wet: 0, depth: 0, rough: 2, tree: 3, built: 0, biome: "minecraft:plains", claim: 0 };
    tweak?.(cx, cz, c);
    return c;
  }, rxs, rzs);
}

const MAIN = world();
const FLAT = flatWorld();

type Rect = { minX: number; minZ: number; maxX: number; maxZ: number };
const rectDist = (r: Rect, x: number, z: number) => Math.hypot(Math.max(r.minX - x, 0, x - r.maxX), Math.max(r.minZ - z, 0, z - r.maxZ));
const inRect = (r: Rect, x: number, z: number) => rectDist(r, x, z) === 0;
/** An exclusion as the ranking sees it: grown by the margin, the far edge inclusive. */
const grow = (e: Rect, margin: number): Rect => ({ minX: e.minX - margin, minZ: e.minZ - margin, maxX: e.maxX + 1 + margin, maxZ: e.maxZ + 1 + margin });
const key = (c: { x: number; z: number }) => `${c.x},${c.z}`;
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;

/** The cells whose centre lies inside the disc, found by scanning blocks instead of reusing the module's own offsets. */
function discCells(map: MacroMap, x: number, z: number): (MacroCell | undefined)[] {
  const out: (MacroCell | undefined)[] = [];
  for (let cz = Math.floor((z - R) / MACRO_CELL); cz <= Math.floor((z + R) / MACRO_CELL); cz++) {
    for (let cx = Math.floor((x - R) / MACRO_CELL); cx <= Math.floor((x + R) / MACRO_CELL); cx++) {
      if (Math.hypot(cx * MACRO_CELL + MACRO_CELL / 2 - x, cz * MACRO_CELL + MACRO_CELL / 2 - z) <= R) out.push(map.cell(cx, cz));
    }
  }
  return out;
}
const knownShare = (map: MacroMap, x: number, z: number) => {
  const cells = discCells(map, x, z);
  return cells.filter(c => c?.gen === 1).length / cells.length;
};

/** The best site within 40 blocks of (x, z) on the full cell lattice; undefined when every one of them is rejected. */
const siteAt = (map: MacroMap, x: number, z: number, extra: Partial<MacroRankOptions> = {}): MacroCandidate | undefined =>
  rankMacroSites(map, { home: [x, z], radius: R, minDistance: 0, maxDistance: 40, exclusions: [], seed: 1, count: 1, strideCells: 1, minKnown: 0.5, ...extra })[0];

const ramp: SampleFn = (cx, cz) => ({ gen: 1, ground: 3 * cx + 2 * cz, wet: 0, depth: 0, rough: 0, tree: 0, built: 0, biome: "minecraft:plains", claim: 0 });

test("MacroMap addresses cells and blocks with floor semantics, also for negative regions", () => {
  const map = new MacroMap();
  for (const [rx, rz] of [[-1, -1], [0, 0], [-2, 3]] as const) map.addRegion(regionOf(ramp, rx, rz));
  assert.equal(map.regionCount, 3);
  assert.equal(map.sampled(), 3 * 256);
  assert.ok(map.hasRegion(-2, 3) && map.hasRegion(-1, -1) && !map.hasRegion(-1, 0) && !map.hasRegion(3, -2));
  assert.deepEqual(map.bounds(), { minX: -1024, minZ: -512, maxX: 511, maxZ: 2047 });
  assert.equal(new MacroMap().bounds(), undefined);

  const cell = (cx: number, cz: number) => map.cell(cx, cz)?.ground;
  assert.equal(cell(0, 0), ramp(0, 0).ground);
  assert.equal(cell(15, 15), ramp(15, 15).ground);
  assert.equal(cell(-1, -1), ramp(-1, -1).ground); // last cell of region (-1,-1)
  assert.equal(cell(-16, -16), ramp(-16, -16).ground); // first cell of region (-1,-1)
  assert.equal(cell(-17, 48), ramp(-17, 48).ground); // first cell of region (-2,3)
  assert.equal(cell(-17, -16), undefined); // region (-2,-1) was never added
  assert.equal(cell(16, 0), undefined);
  assert.equal(cell(0.5, 0), undefined);

  const block = (x: number, z: number) => map.cellAt(x, z)?.ground;
  assert.equal(block(0, 0), ramp(0, 0).ground);
  assert.equal(block(31.9, 31.9), ramp(0, 0).ground);
  assert.equal(block(32, 0), ramp(1, 0).ground);
  assert.equal(block(511.9, 511.9), ramp(15, 15).ground);
  assert.equal(block(512, 0), undefined);
  assert.equal(block(-1, -1), ramp(-1, -1).ground); // floor, not truncation towards zero
  assert.equal(block(-32, -32), ramp(-1, -1).ground);
  assert.equal(block(-32.5, -1), ramp(-2, -1).ground);
  assert.equal(block(-512, -512), ramp(-16, -16).ground);
  assert.equal(block(-513, -512), undefined);
  assert.equal(block(-0.5, 0.5), undefined); // block -0.5 lies in cell -1 and region (-1,0) is missing
  assert.equal(block(-1000, 2000), ramp(-32, 62).ground);
  assert.equal(block(Number.NaN, 0), undefined);
});

test("addRegion repairs odd values, refuses broken regions and replaces a region in place", () => {
  const map = new MacroMap();
  const good = regionOf(ramp, 0, 0);
  assert.throws(() => map.addRegion({ ...good, rx: 0.5 }), RangeError);
  assert.throws(() => map.addRegion({ ...good, rz: Number.NaN }), RangeError);
  assert.throws(() => map.addRegion({ ...good, claim: good.claim.slice(0, 100) }), RangeError);
  assert.equal(map.regionCount, 0);

  const gen = Uint8Array.from(good.gen), claim = good.claim.slice(), wet = good.wet.slice(), depth = good.depth.slice(), ground = Float64Array.from(good.ground), biome = good.biome.slice();
  gen[0] = 7; claim[1] = 9; wet[2] = 250; depth[2] = -5; ground[3] = Number.NaN; biome[4] = 99;
  map.addRegion({ ...good, gen, claim, wet, depth, ground, biome });
  assert.equal(map.cell(0, 0)?.gen, 2); // unknown gen values count as not reached
  assert.equal(map.cell(1, 0)?.claim, 2); // unknown claim values count as unknown
  assert.equal(map.cell(2, 0)?.wet, 100);
  assert.equal(map.cell(2, 0)?.depth, 0);
  assert.equal(map.cell(3, 0)?.gen, 2); // a sampled cell with a non-finite field cannot be used
  assert.equal(map.cell(4, 0)?.biome, "unknown"); // palette index out of range
  assert.equal(map.sampled(), 254);
  assert.equal(map.stampOf(0, 0), 1);
  assert.equal(map.stampOf(5, 5), undefined);

  map.addRegion({ ...good, stamp: 2 });
  assert.equal(map.regionCount, 1);
  assert.equal(map.sampled(), 256);
  assert.equal(map.stampOf(0, 0), 2);
  assert.equal(map.cell(0, 0)?.gen, 1);
});

test("describeMacro summarises coverage, land, water, built cells and biome families", () => {
  const sample: SampleFn = (cx, cz) => {
    const c: CellSample = { ...ramp(cx, cz), ground: 70 };
    if (cx >= 16) return cz >= 8 ? { ...c, gen: 0 } : { ...c, biome: "minecraft:forest" }; // region (1,0): only the upper half is generated
    if (cz < 4) return { ...c, wet: 100, biome: "minecraft:ocean" };
    return { ...c, built: cx < 2 && cz >= 12 ? 50 : 0, biome: cx < 8 ? "minecraft:plains" : "minecraft:desert" };
  };
  const s = describeMacro(buildMap(sample, [0, 1], [0]));
  assert.equal(s.regions, 2);
  assert.equal(s.sampledCells, 256 + 128);
  assert.ok(near(s.generatedShare, 384 / 512));
  assert.ok(near(s.water, 64 / 384));
  assert.ok(near(s.land, 1 - 64 / 384));
  assert.ok(near(s.built, (8 * 50) / (384 * 100)));
  assert.deepEqual(Object.keys(s.families).sort(), ["desert", "forest", "ocean", "plains"]);
  assert.ok(near(s.families.ocean!, 64 / 384) && near(s.families.plains!, 96 / 384) && near(s.families.desert!, 96 / 384) && near(s.families.forest!, 128 / 384));
  assert.deepEqual(describeMacro(new MacroMap()), { regions: 0, sampledCells: 0, generatedShare: 0, land: 0, water: 0, built: 0, families: {} });

  const all = describeMacro(MAIN);
  assert.equal(all.regions, 49);
  assert.equal(all.generatedShare, 1);
  assert.ok(all.water > 0.1 && all.built > 0 && near(all.land + all.water, 1));
  for (const f of ["plains", "forest", "desert", "ocean", "snow"] as const) assert.ok((all.families[f] ?? 0) > 0, f);
});

test("snapshot derives slopes and flags from the neighbouring cells and treats missing cells as not generated", () => {
  const at = (per: number) => {
    const map = buildMap((cx, cz) => ({ ...ramp(cx, cz), ground: 100 + per * cx, rough: 2 }), [0], [0]);
    const win = map.snapshot(0, 0, 15, 15), i = 8 * win.w + 8;
    return { slope: win.slope[i]!, flags: win.flags[i]! };
  };
  assert.equal(at(2).slope, 2 / 32);
  assert.equal(at(2).flags, MACRO_FLAG.FLAT);
  assert.equal(at(3).flags, MACRO_FLAG.GENTLE); // 3/32 is just above the flat limit
  assert.equal(at(8).flags, 0);
  assert.equal(at(12).flags, MACRO_FLAG.STEEP);

  const map = buildMap(ramp, [0], [0]);
  const win = map.snapshot(-2, -2, 1, 1);
  assert.deepEqual([win.w, win.h], [4, 4]);
  assert.equal(win.gen[0], 0);
  assert.equal(win.gen[2 * 4 + 2], 1);
  assert.throws(() => map.snapshot(3, 0, 2, 0), RangeError);
  assert.throws(() => map.snapshot(0.5, 0, 2, 2), RangeError);
});

test("ranking prefers the flat green meadow to the steep peak, the sea and the dunes although it is further away", () => {
  const ranked = rankMacroSites(MAIN, opts({ count: 60 }));
  const best = ranked[0]!;
  assert.ok(inRect(MEADOW, best.x, best.z), `best site ${best.x},${best.z} is outside the meadow`);
  assert.equal(best.family, "plains");
  assert.match(best.biome, /^minecraft:(sunflower_)?plains$/);
  assert.ok(best.score >= 0.7, String(best.score));
  assert.ok(best.metrics.distance > 800);
  assert.deepEqual([best.metrics.steep, best.metrics.wet, best.metrics.built, best.metrics.known], [0, 0, 0, 1]);
  assert.ok(best.metrics.flat >= 0.9);
  assert.ok(best.notes.includes("ebenes Grasland"), best.notes.join());

  const peak = ranked.find(c => Math.hypot(c.x - PEAK[0], c.z - PEAK[1]) < PEAK_RADIUS);
  assert.ok(peak, "the peak should be listed, far down");
  assert.ok(peak.metrics.distance < best.metrics.distance && peak.score < 0.1, `${peak.score}`);
  const others = ranked.filter(c => c.family !== "plains");
  assert.ok(others.length > 0 && others.every(c => c.score <= best.score - 0.15));
  assert.equal(others[0]!.family, "desert");
});

test("towns, open water and steep terrain are told apart", () => {
  assert.equal(siteAt(MAIN, 0, 0), undefined); // the town: far more than 6 % built
  assert.equal(siteAt(MAIN, -1300, 0), undefined); // the open ocean: more than 55 % water
  const peak = siteAt(MAIN, PEAK[0], PEAK[1])!;
  assert.equal(peak.score, 0);
  assert.ok(peak.metrics.steep > 0.9);
  assert.match(peak.notes[0]!, /^(Hochgebirge|steile Hänge)$/);
  const hills = siteAt(MAIN, 1000, -1000)!;
  assert.ok(hills.metrics.tree > 0.6 && hills.notes.includes("dichter Wald"));
  assert.ok(siteAt(MAIN, 900, 425)!.score > 0.7);

  const ranked = rankMacroSites(MAIN, opts({ exclusions: [], minDistance: 0, count: 150 }));
  assert.ok(ranked.length > 20);
  for (const c of ranked) {
    const cells = discCells(MAIN, c.x, c.z).filter((k): k is MacroCell => k?.gen === 1);
    assert.ok(cells.reduce((s, k) => s + k.built, 0) / (100 * cells.length) <= 0.06, `built ${key(c)}`);
    assert.ok(cells.reduce((s, k) => s + k.wet, 0) / (100 * cells.length) <= 0.55, `wet ${key(c)}`);
  }
});

test("no site comes closer to an exclusion than its radius plus the margin", () => {
  const outpost: Exclusion = { minX: 600, minZ: 300, maxX: 700, maxZ: 380, reason: "Außenposten" };
  const exclusions = [EXCLUSION, outpost];
  for (const margin of [undefined, 0, 300]) {
    const m = margin ?? 90;
    const ranked = rankMacroSites(FLAT, opts({ count: 200, minDistance: 0, maxDistance: 1400, exclusions, ...(margin === undefined ? {} : { margin }) }));
    assert.ok(ranked.length >= 15);
    for (const c of ranked) {
      for (const e of exclusions) {
        assert.ok(rectDist(grow(e, m), c.x, c.z) > R, `${key(c)} touches ${e.reason} (margin ${m})`);
        assert.ok(rectDist(e, c.x, c.z) >= R + m, `${key(c)} is closer than radius + margin to ${e.reason}`);
      }
    }
  }
  const free = rankMacroSites(FLAT, opts({ count: 200, minDistance: 0, maxDistance: 1400, exclusions: [] }));
  assert.ok(free.some(c => rectDist(EXCLUSION, c.x, c.z) < R), "without exclusions the town would be built over");
});

test("sites must be mostly sampled: unexplored and ungenerated edges are rejected unless minKnown is lowered", () => {
  const edge = flatWorld((cx, cz, c) => { if (cx * MACRO_CELL >= 800) c.gen = cz < 0 ? 0 : 2; });
  const o = opts({ count: 150, minDistance: 0, maxDistance: 1700, exclusions: [] });
  const strict = rankMacroSites(edge, o);
  assert.ok(strict.length >= 10);
  for (const c of strict) {
    const known = knownShare(edge, c.x, c.z);
    assert.ok(known >= 0.92, `${key(c)} is only ${known} known`);
    assert.ok(near(known, c.metrics.known, 0.001));
    assert.ok(c.x < 800);
  }
  const lenient = rankMacroSites(edge, { ...o, minKnown: 0.3 });
  assert.ok(lenient.some(c => c.metrics.known < 0.92));
  assert.ok(lenient.every(c => c.metrics.known >= 0.3 - 0.001 && near(knownShare(edge, c.x, c.z), c.metrics.known, 0.001)));
  assert.ok(Math.max(...lenient.map(c => c.x)) > Math.max(...strict.map(c => c.x)));

  // the edge of the map counts as unexplored too
  const island = flatWorld(undefined, [0, 1], [0, 1]);
  const inner = rankMacroSites(island, opts({ home: [512, 512], count: 100, minDistance: 0, maxDistance: 900, exclusions: [] }));
  assert.ok(inner.length >= 3);
  for (const c of inner) assert.ok(knownShare(island, c.x, c.z) >= 0.92, key(c));
});

test("claimed cells reject a site, while unsampled cells with an unknown claim only cost score", () => {
  const protectedBlock = (cx: number, cz: number) => cx >= 6 && cx <= 12 && cz >= 6 && cz <= 12;
  const unknownClaim = (cx: number, cz: number) => cx >= -14 && cx <= -8 && cz >= 2 && cz <= 5;
  const unsampledProtected = (cx: number, cz: number) => cx >= 20 && cx <= 24 && cz >= 0 && cz <= 4;
  const unsampledUnknown = (cx: number, cz: number) => cx >= -4 && cx <= -2 && cz >= -26 && cz <= -24;
  const map = flatWorld((cx, cz, c) => {
    if (protectedBlock(cx, cz)) c.claim = 1;
    if (unknownClaim(cx, cz)) c.claim = 2;
    if (unsampledProtected(cx, cz)) { c.gen = 0; c.claim = 1; }
    if (unsampledUnknown(cx, cz)) { c.gen = 0; c.claim = 2; }
  });
  const o = opts({ count: 200, minDistance: 0, maxDistance: 1400, exclusions: [] });
  const touches = (m: MacroMap, c: MacroCandidate) => discCells(m, c.x, c.z).some(k => k && (k.claim === 1 || (k.gen === 1 && k.claim !== 0)));
  const ranked = rankMacroSites(map, o);
  assert.ok(ranked.length >= 15);
  for (const c of ranked) assert.ok(!touches(map, c), `${key(c)} contains a claimed cell`);
  assert.ok(rankMacroSites(FLAT, o).some(c => touches(map, c)), "the claims should be in the way of some sites");

  // an unknown claim on cells that were never sampled is only a doubt: the site stays, but pays for it
  const doubt = siteAt(map, -80, -784, { maxDistance: 1, minKnown: 0.92 }), clean = siteAt(FLAT, -80, -784, { maxDistance: 1, minKnown: 0.92 });
  assert.ok(doubt && clean);
  const cells = discCells(map, -80, -784);
  assert.equal(cells.filter(k => k?.gen === 0 && k.claim === 2).length, 9);
  assert.ok(near(doubt.metrics.claimed, 9 / cells.length, 0.001) && near(doubt.metrics.known, 1 - 9 / cells.length, 0.001));
  assert.ok(clean.score - doubt.score > 0.02, `${clean.score} vs ${doubt.score}`);
});

test("earlier failed centres are kept 1.5 radii away", () => {
  const o = opts({ count: 6, minDistance: 0, maxDistance: 1400, exclusions: [] });
  const first = rankMacroSites(FLAT, o);
  assert.ok(first.length >= 3);
  const rejected = first.slice(0, 3).map((c): V2 => [c.x, c.z]);
  const next = rankMacroSites(FLAT, { ...o, rejected, count: 40 });
  assert.ok(next.length >= 5);
  for (const c of next) for (const p of rejected) assert.ok(Math.hypot(c.x - p[0], c.z - p[1]) >= 1.5 * R, key(c));
  assert.deepEqual(rankMacroSites(FLAT, { ...o, rejected: [[Number.NaN, 0]] }), first);

  const best = rankMacroSites(MAIN, opts({ count: 1 }))[0]!;
  const second = rankMacroSites(MAIN, opts({ count: 1, rejected: [[best.x, best.z]] }))[0]!;
  assert.ok(Math.hypot(second.x - best.x, second.z - best.z) >= 1.5 * R);
  assert.ok(second.score <= best.score);
});

test("equal seeds give identical rankings, other seeds explore differently within +-0.02", () => {
  const o = opts({ count: 60, minDistance: 0, maxDistance: 1400, exclusions: [] });
  const a = rankMacroSites(FLAT, { ...o, seed: 5 });
  assert.deepEqual(rankMacroSites(FLAT, { ...o, seed: 5 }), a);
  assert.notDeepEqual(rankMacroSites(FLAT, { ...o, seed: 6 }), a);
  const tops = new Set<string>();
  for (let seed = 1; seed <= 8; seed++) tops.add(key(rankMacroSites(FLAT, { ...o, seed, count: 1 })[0]!));
  assert.ok(tops.size >= 2, "different seeds should not all pick the same site");

  // a stride wider than 1.4 radii keeps every lattice point, so the same sites can be compared across seeds
  const wide = { ...o, strideCells: 12, count: 500 };
  const s1 = rankMacroSites(FLAT, { ...wide, seed: 1 }), s2 = new Map(rankMacroSites(FLAT, { ...wide, seed: 2 }).map(c => [key(c), c.score]));
  assert.equal(s2.size, s1.length);
  let moved = 0;
  for (const c of s1) {
    const other = s2.get(key(c));
    assert.ok(other !== undefined && Math.abs(other - c.score) <= 0.0401, key(c));
    if (other !== c.score) moved++;
  }
  assert.ok(moved > s1.length / 2);

  for (let seed = 1; seed <= 12; seed++) {
    const top = rankMacroSites(MAIN, opts({ seed, count: 1 }))[0]!;
    assert.ok(inRect(MEADOW, top.x, top.z), `seed ${seed} chose ${key(top)}`);
  }
});

test("avoided biome families lose a quarter of their score", () => {
  const o = opts({ count: 200 });
  const base = rankMacroSites(MAIN, o), avoided = rankMacroSites(MAIN, { ...o, avoidFamilies: ["plains"] });
  assert.equal(base[0]!.family, "plains");
  assert.equal(avoided[0]!.family, "desert");
  assert.equal(rankMacroSites(MAIN, { ...o, avoidFamilies: ["desert"] })[0]!.family, "plains");
  const after = new Map(avoided.map(c => [key(c), c]));
  let compared = 0, penalised = 0;
  for (const c of base) {
    const other = after.get(key(c));
    if (!other) continue;
    compared++;
    if (c.family !== "plains") assert.equal(other.score, c.score);
    else if (c.score >= 0.3) { penalised++; assert.ok(near(c.score - 0.25, other.score, 0.0011), `${key(c)}: ${c.score} -> ${other.score}`); }
  }
  assert.ok(compared >= 10 && penalised >= 1);
});

test("candidates are sorted, spaced, inside the annulus and fully described", () => {
  const o = opts({ count: 12, minDistance: 500, maxDistance: 2000 });
  const ranked = rankMacroSites(MAIN, o);
  assert.ok(ranked.length >= 6 && ranked.length <= 12);
  const metricKeys = ["built", "claimed", "coast", "deep", "distance", "diversity", "flat", "known", "meanGround", "relief", "steep", "tree", "wet"];
  ranked.forEach((c, i) => {
    if (i > 0) assert.ok(ranked[i - 1]!.score >= c.score);
    const d = Math.hypot(c.x, c.z);
    assert.ok(d >= 500 && d <= 2000 && c.metrics.distance === Math.round(d));
    assert.equal(c.radius, R);
    assert.ok(c.score >= 0 && c.score <= 1);
    assert.deepEqual(Object.keys(c.metrics).sort(), metricKeys);
    assert.ok(c.metrics.diversity >= 0 && c.metrics.diversity <= 1 && c.metrics.steep + c.metrics.flat <= 1.001);
    assert.ok(c.notes.length <= 4 && c.notes.every(n => typeof n === "string" && n.length > 0));
    assert.ok(near(Object.values(c.shares).reduce((s, v) => s + v, 0), 1, 1e-6));
    assert.equal(c.family, dominantFamily(c.shares));
    assert.ok(c.biome.startsWith("minecraft:"));
    for (const other of ranked.slice(i + 1)) assert.ok(Math.hypot(c.x - other.x, c.z - other.z) >= 1.4 * R - 1e-6);
  });
  assert.deepEqual(rankMacroSites(MAIN, opts({ count: 0 })), []);
  assert.deepEqual(rankMacroSites(new MacroMap(), opts()), []);
  assert.deepEqual(rankMacroSites(MAIN, opts({ minDistance: 3000, maxDistance: 2000 })), []);
  assert.throws(() => rankMacroSites(MAIN, opts({ radius: 0 })), RangeError);
});

test("shorelines count as coast and are described as harbour land", () => {
  const map = flatWorld((cx, _cz, c) => {
    if (cx * MACRO_CELL + MACRO_CELL / 2 < 0) { c.wet = 100; c.ground = 58; c.depth = 3; c.biome = "minecraft:ocean"; c.tree = 0; }
  });
  const ranked = rankMacroSites(map, opts({ home: [700, 0], count: 100, minDistance: 0, maxDistance: 1300, exclusions: [] }));
  const coastal = ranked.filter(c => c.metrics.coast === 1);
  assert.ok(coastal.length >= 1);
  for (const c of coastal) {
    assert.ok(c.metrics.wet >= 0.079 && c.metrics.wet <= 0.351, `${c.metrics.wet}`);
    assert.ok(c.notes.includes("Küste mit Hafenpotenzial"), c.notes.join());
  }
  for (const c of ranked.filter(c => c.metrics.coast === 0)) assert.ok(!c.notes.includes("Küste mit Hafenpotenzial") && (c.metrics.wet < 0.0805 || c.metrics.wet > 0.3495));
  const win = map.snapshot(-3, 0, 3, 0), flag = (cx: number) => win.flags[cx + 3]!;
  assert.equal(flag(-1) & MACRO_FLAG.WATER, MACRO_FLAG.WATER);
  assert.equal(flag(-1) & MACRO_FLAG.SHORE, 0); // water itself is not shore
  assert.equal(flag(0) & MACRO_FLAG.SHORE, MACRO_FLAG.SHORE); // the first dry cell
  assert.equal(flag(1) & MACRO_FLAG.SHORE, 0);
});

test("the style gate follows the site: no sandstone on the meadow, no timber town in the desert", () => {
  const ranked = rankMacroSites(MAIN, opts({ count: 60 }));
  const meadow = ranked.find(c => c.family === "plains")!, desert = ranked.find(c => c.family === "desert")!;
  assert.equal(kitFit("sunlit_sandstone", meadow.shares), 0);
  assert.equal(kitFit("terracotta_mesa", meadow.shares), 0);
  assert.ok(kitFit("sunlit_sandstone", desert.shares) > 0.3);
  assert.equal(kitFit("sakura_shrine", desert.shares), 0);
  assert.notEqual(compatibleKits(desert.shares)[0]!.id, "timber_town");
});

const EDGE_WORLD = (poison?: (c: CellSample) => void) => flatWorld((cx, _cz, c) => {
  if (cx >= 24) c.gen = 0; // explored: x < 768
  else if (cx >= 20 && poison) poison(c);
}, [0, 1], [0, 1]);
const FRONT = { home: [400, 500] as V2, radius: 512, exclusions: [] as Exclusion[], count: 6, maxDistance: 3000, seed: 3 };

test("frontier spots lie on sampled land next to unexplored cells and keep their distance", () => {
  const map = EDGE_WORLD();
  const spots = frontierSpots(map, FRONT);
  assert.ok(spots.length >= 3 && spots.length <= 6);
  for (const s of spots) {
    const cx = Math.floor(s.x / MACRO_CELL), cz = Math.floor(s.z / MACRO_CELL), c = map.cell(cx, cz)!;
    assert.deepEqual([c.gen, c.claim], [1, 0]);
    assert.ok(c.wet < 30 && c.built <= 5);
    let unexplored = 0;
    for (let dj = -3; dj <= 3; dj++) for (let di = -3; di <= 3; di++) if ((di || dj) && (map.cell(cx + di, cz + dj)?.gen ?? 0) === 0) unexplored++;
    assert.ok(unexplored >= 4, `${key(s)} has only ${unexplored} unexplored cells around`);
    assert.equal(s.radius, 512);
    assert.ok(s.why.length > 0);
  }
  spots.forEach((s, i) => { for (const o of spots.slice(i + 1)) assert.ok(Math.hypot(s.x - o.x, s.z - o.z) >= 600); });
  assert.deepEqual(frontierSpots(map, FRONT), spots);
  assert.notDeepEqual(frontierSpots(map, { ...FRONT, seed: 4 }).map(key), spots.map(key));
  assert.ok(frontierSpots(map, { ...FRONT, count: 2 }).length <= 2);
  assert.deepEqual(frontierSpots(map, { ...FRONT, count: 0 }), []);
  assert.ok(frontierSpots(map, { ...FRONT, maxDistance: 300 }).every(s => Math.hypot(s.x - 400, s.z - 500) <= 300));

  const stone: Exclusion = { minX: 500, minZ: -100, maxX: 1100, maxZ: 1200, reason: "Stadt" };
  const west = frontierSpots(map, { ...FRONT, exclusions: [stone] });
  assert.ok(west.length >= 2);
  for (const s of west) assert.ok(rectDist(grow(stone, 90), s.x, s.z) > 0, `${key(s)} is inside the grown exclusion`);
});

test("frontier spots skip water, steep, built and claimed land and need an unexplored neighbourhood", () => {
  const poisons: [string, (c: CellSample) => void][] = [
    ["water", c => { c.wet = 100; c.depth = 20; c.ground = 40; }], ["steep", c => { c.rough = 40; }], ["built", c => { c.built = 60; }],
    ["protected", c => { c.claim = 1; }], ["unknown claim", c => { c.claim = 2; }]
  ];
  for (const [what, poison] of poisons) {
    const spots = frontierSpots(EDGE_WORLD(poison), FRONT);
    assert.ok(spots.length >= 1, what);
    for (const s of spots) assert.ok(s.x < 640, `${what}: spot ${key(s)} sits in the poisoned strip`);
  }
  assert.deepEqual(frontierSpots(FLAT, { ...FRONT, home: [0, 0], maxDistance: 400 }), []);
  assert.deepEqual(frontierSpots(new MacroMap(), FRONT), []);
  assert.throws(() => frontierSpots(FLAT, { ...FRONT, radius: 0 }), RangeError);
});
