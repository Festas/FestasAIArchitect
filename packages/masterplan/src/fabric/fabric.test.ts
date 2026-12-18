import test from "node:test";
import assert from "node:assert/strict";
import { validateState } from "@festas/city-planner";
import { ALLOWED_MATERIALS } from "../materials.js";
import { Rng } from "../rng.js";
import { VoxelWriter, type Op } from "../writer.js";
import { isWaterSafe } from "./common.js";
import { compileFabric, makeScene, type Scene } from "./fixture.js";
import { bridgeScene, fullScene, parkScene, wallScene } from "./qa.js";
import { TREE_SPECIES, plantTree, treeReach } from "./trees.js";

const nameOf = (state: string) => state.replace(/^minecraft:/, "").replace(/\[.*$/, "");
const air = (state: string) => nameOf(state) === "air";
const key = (o: { x: number; y: number; z: number }) => `${o.x},${o.y},${o.z}`;
const solid = (ops: Op[]) => ops.filter(o => !air(o.state));

function assertValid(ops: Op[], label: string) {
  for (const o of ops) {
    assert.doesNotThrow(() => validateState(o.state), `${label}: ${o.state}`);
    assert.ok(air(o.state) || ALLOWED_MATERIALS.has(nameOf(o.state)), `${label}: ${o.state} is not allowlisted`);
  }
}

const scenes = new Map<string, Scene>();
const scene = (name: string, make: () => Scene) => { if (!scenes.has(name)) scenes.set(name, make()); return scenes.get(name)!; };
const full = (kit = "timber_town") => scene(`full-${kit}`, () => fullScene(7, kit));

test("every fabric element emits valid, allowlisted states across kits", () => {
  for (const kit of ["timber_town", "gothic_stone", "nordic"]) {
    const ops = compileFabric(full(kit)).ops();
    assert.ok(ops.length > 5000, kit);
    assertValid(ops, kit);
  }
  assertValid(compileFabric(scene("park", () => parkScene(5, "timber_town"))).ops(), "parks");
  assertValid(compileFabric(scene("wall", () => wallScene(5, "gothic_stone", "stone"))).ops(), "wall");
  for (const kind of ["palisade", "hedge", "retaining", "rampart"] as const) assertValid(compileFabric(wallScene(5, "nordic", kind)).ops(), kind);
});

test("overlapping windows produce identical blocks in the overlap", () => {
  const cases: [string, Scene, { minX: number; maxX: number }, { minX: number; maxX: number }][] = [
    ["full", full(), { minX: 0, maxX: 99 }, { minX: 60, maxX: 159 }],
    ["bridge", scene("bridge", () => bridgeScene(5, "gothic_stone")), { minX: 0, maxX: 69 }, { minX: 30, maxX: 119 }],
    ["wall", scene("wall", () => wallScene(5, "gothic_stone", "stone")), { minX: 0, maxX: 69 }, { minX: 40, maxX: 119 }]
  ];
  for (const [label, sc, a, b] of cases) {
    const zs = { minZ: sc.window.minZ, maxZ: sc.window.maxZ };
    const opsA = new Map(solid(compileFabric(sc, { ...a, ...zs }).ops()).map(o => [key(o), o.state]));
    const opsB = new Map(solid(compileFabric(sc, { ...b, ...zs }).ops()).map(o => [key(o), o.state]));
    const lo = Math.max(a.minX, b.minX) + 1, hi = Math.min(a.maxX, b.maxX) - 1;
    let seen = 0;
    for (const [k, state] of opsA) {
      const x = Number(k.split(",")[0]);
      if (x < lo || x > hi) continue;
      seen++;
      assert.equal(opsB.get(k), state, `${label} differs at ${k}`);
    }
    for (const [k, state] of opsB) {
      const x = Number(k.split(",")[0]);
      if (x >= lo && x <= hi) assert.equal(opsA.get(k), state, `${label} differs at ${k}`);
    }
    assert.ok(seen > 200, `${label}: overlap holds content`);
  }
});

test("compiling twice yields the same blocks, and fields differ from one another", () => {
  const sc = full();
  const a = compileFabric(sc).ops(), b = compileFabric(sc).ops();
  assert.deepEqual(a.map(o => `${key(o)}${o.state}`), b.map(o => `${key(o)}${o.state}`));
  const field = (angle: number) => makeScene({ seed: 3, preset: "flat", window: { minX: 0, minZ: 0, maxX: 47, maxZ: 47 },
    elements: [{ type: "field", poly: [[4, 4], [44, 4], [44, 44], [4, 44]], crop: "wheat", angle }] });
  const rows = (angle: number) => compileFabric(field(angle)).ops().filter(o => nameOf(o.state) === "farmland").map(key).join("|");
  assert.equal(rows(20), rows(20));
  assert.notEqual(rows(20), rows(65));
  assert.ok(rows(20).length > 200);
});

test("bridges use water-safe blocks over water and their piers reach the river bed", () => {
  const sc = scene("bridge", () => bridgeScene(5, "gothic_stone"));
  const ops = solid(compileFabric(sc).ops());
  const { hf, raster } = sc;
  let deck = 0;
  const submerged = new Map<string, Op>();
  for (const o of ops) {
    const wy = hf.waterAt(o.x, o.z);
    if (wy === undefined || !hf.wetAt(o.x, o.z) || o.y > wy) continue;
    assert.ok(isWaterSafe(nameOf(o.state)), `${o.state} stands in water at ${key(o)}`);
    submerged.set(key(o), o);
  }
  for (let x = sc.window.minX; x <= sc.window.maxX; x++) for (let z = sc.window.minZ; z <= sc.window.maxZ; z++) if (raster.surfaceAt(x, z) === "bridge") deck++;
  assert.ok(deck > 40, "bridge deck exists");
  const rooted = [...submerged.values()].filter(o => o.y <= hf.groundAt(o.x, o.z) + 1);
  assert.ok(rooted.length > 6, "piers or abutments stand on the river bed");
  // every submerged block must be face-connected to a block resting on the bed
  const seen = new Set(rooted.map(key));
  const queue = [...rooted];
  while (queue.length) {
    const o = queue.pop()!;
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const) {
      const k = `${o.x + dx},${o.y + dy},${o.z + dz}`, n = submerged.get(k);
      if (n && !seen.has(k)) { seen.add(k); queue.push(n); }
    }
  }
  const lost = [...submerged.keys()].filter(k => !seen.has(k));
  assert.equal(lost.length, 0, `submerged bridge blocks without support: ${lost.slice(0, 5).join(" ")}`);
});

/** Every block of the layer is face-connected to a block that rests on (or in) the natural ground. */
function floating(sc: Scene, ops: Op[]): Op[] {
  const cells = new Map(ops.map(o => [key(o), o]));
  const seen = new Set<string>(), queue: Op[] = [];
  for (const o of ops) if (o.y <= sc.hf.groundAt(o.x, o.z) + 1) { seen.add(key(o)); queue.push(o); }
  while (queue.length) {
    const o = queue.pop()!;
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const) {
      const k = `${o.x + dx},${o.y + dy},${o.z + dz}`, n = cells.get(k);
      if (n && !seen.has(k)) { seen.add(k); queue.push(n); }
    }
  }
  return ops.filter(o => !seen.has(key(o)));
}

test("wall footings reach natural ground on hills", () => {
  const path = [[24, 30], [60, 18], [98, 30], [104, 64], [96, 98], [60, 106], [26, 96], [16, 62]];
  const sc = scene("wall-hills", () => makeScene({ seed: 5, preset: "hills", kit: "gothic_stone", window: { minX: 0, minZ: 0, maxX: 119, maxZ: 119 },
    elements: [{ type: "wall", kind: "stone", path, closed: true, height: 9, thickness: 4, crenellated: true, towers: { spacing: 32, radius: 3, height: 13 }, gates: [{ at: 0.3, width: 5 }] }] }));
  const ops = solid(compileFabric(sc).ops()).filter(o => o.layer === "structure");
  assert.ok(ops.length > 3000);
  const columns = new Set(ops.map(o => `${o.x},${o.z}`));
  assert.ok(columns.size > 300);
  const lost = floating(sc, ops);
  assert.equal(lost.length, 0, `floating wall blocks: ${lost.slice(0, 5).map(key).join(" ")}`);
  const low = ops.filter(o => o.y <= sc.hf.groundAt(o.x, o.z) + 1 && sc.raster.surfaceAt(o.x, o.z) === "wall");
  assert.ok(low.length > 300, "footings touch the ground along the wall");
});

test("a raised road gets retaining walls on its made-up banks", () => {
  const sc = scene("slope", () => {
    const s = makeScene({ seed: 11, preset: "plains", window: { minX: 0, minZ: 0, maxX: 95, maxZ: 95 }, kit: "gothic_stone",
      elements: [{ type: "road", kind: "street", path: [[4, 30], [40, 44], [90, 40]], width: 5, curb: true, lamps: "none", smooth: 0.8 }] });
    for (let x = 0; x < 96; x++) for (let z = 0; z < 96; z++) if (s.raster.surfaceAt(x, z) === "street") s.raster.target[s.raster.index(x, z)]! += 4;
    return s;
  });
  const ops = solid(compileFabric(sc).ops());
  const byColumn = new Map<string, Op[]>();
  for (const o of ops) { const k = `${o.x},${o.z}`; (byColumn.get(k) ?? byColumn.set(k, []).get(k)!).push(o); }
  let banks = 0, walled = 0;
  for (let x = 1; x < 95; x++) for (let z = 1; z < 95; z++) {
    if (sc.raster.surfaceAt(x, z) !== "natural") continue;
    const road = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => sc.raster.surfaceAt(x + dx!, z + dz!) === "street" ? sc.raster.targetAt(x + dx!, z + dz!)! : -1).reduce((a, b) => Math.max(a, b), -1);
    if (road < 0 || road - sc.hf.groundAt(x, z) < 3) continue;
    banks++;
    if ((byColumn.get(`${x},${z}`) ?? []).filter(o => o.y > sc.hf.groundAt(x, z) && o.y < road).length >= 2) walled++;
  }
  assert.ok(banks > 20, "scene has filled banks");
  assert.ok(walled / banks > 0.6, `${walled}/${banks} filled bank columns have a retaining wall`);
});

test("trees: persistent leaves, all connected to a log, within reach", () => {
  for (const species of TREE_SPECIES) for (const size of [0, 0.2, 0.5, 0.8, 1]) for (let seed = 1; seed <= 12; seed++) {
    const w = new VoxelWriter({ minX: -40, maxX: 40, minZ: -40, maxZ: 40 });
    plantTree(w, species, 0, 64, 0, new Rng(seed * 7919 + size * 100), size);
    const label = `${species}@${size}#${seed}`;
    const cells = new Map(w.ops().map(o => [key(o), o.state]));
    assert.ok(cells.size > 3, label);
    const logs: string[] = [];
    let reach = 0;
    for (const [k, state] of cells) {
      const n = nameOf(state), [x, y, z] = k.split(",").map(Number) as [number, number, number];
      reach = Math.max(reach, Math.abs(x), Math.abs(z));
      assert.ok(ALLOWED_MATERIALS.has(n), `${label}: ${state}`);
      assert.doesNotThrow(() => validateState(state), `${label}: ${state}`);
      if (n.endsWith("_log")) logs.push(k);
      if (n.endsWith("_leaves")) assert.match(state, /persistent=true/, label);
      assert.ok(y >= 65 || n.includes("log") || n.includes("roots") || n.includes("leaves"), `${label}: ${state} below ground`);
    }
    assert.ok(logs.length > 0, label);
    assert.ok(reach <= treeReach(species, size), `${label}: reach ${reach} > ${treeReach(species, size)}`);
    const dist = new Map<string, number>(logs.map(k => [k, 0]));
    let frontier = logs;
    for (let d = 1; d <= 7 && frontier.length; d++) {
      const next: string[] = [];
      for (const k of frontier) {
        const [x, y, z] = k.split(",").map(Number) as [number, number, number];
        for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const) {
          const nk = `${x + dx},${y + dy},${z + dz}`;
          if (!dist.has(nk) && nameOf(cells.get(nk) ?? "minecraft:air").endsWith("_leaves")) { dist.set(nk, d); next.push(nk); }
        }
      }
      frontier = next;
    }
    for (const [k, state] of cells) if (nameOf(state).endsWith("_leaves")) assert.ok(dist.has(k), `${label}: leaf ${k} is not within 7 of a log`);
  }
});

test("performance: a 64x64 window and a 160x160 scene compile within budget", () => {
  const sc = full();
  let t = Date.now();
  compileFabric(sc, { minX: 40, minZ: 40, maxX: 103, maxZ: 103 });
  assert.ok(Date.now() - t < 1500, `64x64 window took ${Date.now() - t} ms`);
  t = Date.now();
  compileFabric(sc);
  assert.ok(Date.now() - t < 6000, `160x160 scene took ${Date.now() - t} ms`);
});
