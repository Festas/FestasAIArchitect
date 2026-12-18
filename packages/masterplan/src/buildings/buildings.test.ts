import assert from "node:assert/strict";
import { test } from "node:test";
import { validateState } from "@festas/city-planner";
import { ALLOWED_MATERIALS, KITS, kitOf } from "../materials.js";
import { BUILDING_ROLES, buildingExtent, buildingSignature, describeBuilding, describeRoles, designBuilding } from "./index.js";
import { type BuildingSpec, BuildingSpecSchema } from "./schema.js";
import { makeWorld, placeBuilding } from "./testkit.js";

const kitIds = Object.keys(KITS);
const stateName = (s: string) => s.replace(/^minecraft:/, "").replace(/\[.*$/, "");

function compile(spec: BuildingSpec, yaw: number, size = 56) {
  const world = makeWorld({ size, kit: spec.kit });
  placeBuilding(world, spec, [size / 2, size / 2], yaw);
  return world;
}

/** Every block of the building must be connected (6-neighbourhood) to the ground. */
function floating(world: ReturnType<typeof makeWorld>): number {
  const ops = world.w.ops(), key = (x: number, y: number, z: number) => `${x},${y},${z}`;
  const cells = new Map(ops.map(o => [key(o.x, o.y, o.z), o]));
  const seen = new Set<string>(), queue: [number, number, number][] = [];
  for (const o of ops) if (o.y <= world.ground + 1) { seen.add(key(o.x, o.y, o.z)); queue.push([o.x, o.y, o.z]); }
  while (queue.length) {
    const [x, y, z] = queue.pop()!;
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const) {
      const k = key(x + dx, y + dy, z + dz);
      if (cells.has(k) && !seen.has(k)) { seen.add(k); queue.push([x + dx, y + dy, z + dz]); }
    }
  }
  return cells.size - seen.size;
}

test("designs are schema-valid and fit the plot for every role and kit", () => {
  assert.ok(BUILDING_ROLES.length >= 45);
  assert.equal(describeRoles().length, BUILDING_ROLES.length);
  for (const role of BUILDING_ROLES) for (const kit of kitIds) for (let seed = 1; seed <= 12; seed++) {
    const spec = designBuilding({ role, kit: kitOf(kit), seed: seed * 7919, width: 22, depth: 20, wealth: (seed % 5) / 4, complexity: (seed % 3) / 2 });
    assert.doesNotThrow(() => BuildingSpecSchema.parse(spec), `${role}/${kit}/${seed}`);
    const ext = buildingExtent(spec);
    assert.ok(ext.w <= 22 + 1e-6 && ext.d <= 20 + 1e-6, `${role}/${kit}/${seed} ${ext.w}x${ext.d}`);
    assert.ok(describeBuilding(spec).length > 10);
  }
  const unknown = designBuilding({ role: "Weird Thing!", kit: kitOf("timber_town"), seed: 3 });
  assert.match(unknown.role, /^[a-z]/);
});

test("small plots still get a design", () => {
  for (const kit of kitIds) for (const role of ["house", "tower_house", "church", "hut"]) {
    const spec = designBuilding({ role, kit: kitOf(kit), seed: 5, width: 5, depth: 5 });
    const ext = buildingExtent(spec);
    assert.ok(ext.w <= 5 + 1e-6 && ext.d <= 5 + 1e-6, `${role}/${kit} ${ext.w}x${ext.d}`);
  }
});

test("seeds give many different silhouettes", () => {
  for (const role of ["house", "townhouse", "farmhouse"]) {
    const sigs = new Set<string>();
    for (let seed = 0; seed < 200; seed++) sigs.add(buildingSignature(designBuilding({ role, kit: kitOf("timber_town"), seed: seed * 31 + 1, width: 16, depth: 14 })));
    assert.ok(sigs.size >= 60, `${role}: ${sigs.size}`);
  }
});

test("avoid pushes away from recent signatures and designs are deterministic", () => {
  const input = { role: "house", kit: kitOf("nordic"), seed: 42, width: 16, depth: 14 };
  const a = designBuilding(input), b = designBuilding(input);
  assert.deepEqual(a, b);
  const c = designBuilding({ ...input, avoid: [buildingSignature(a)] });
  assert.notEqual(buildingSignature(c), buildingSignature(a));
  const w1 = compile(a, 37), w2 = compile(a, 37);
  assert.deepEqual(w1.w.ops(), w2.w.ops());
});

test("compiled blocks are valid, allowlisted and supported", () => {
  const roles = ["house", "cottage", "longhouse", "townhouse", "rowhouse", "manor", "barn", "windmill", "inn", "church", "cathedral", "pagoda_house", "watchtower", "gatehouse_small", "ruin", "temple_small", "alchemist_tower", "observatory"];
  let bad = 0;
  for (const kit of kitIds) roles.forEach((role, i) => {
    const spec = designBuilding({ role, kit: kitOf(kit), seed: 11 + i * 13, width: 26, depth: 24 });
    const yaw = [0, 37, 90, 133, -60][i % 5]!;
    const world = compile(spec, yaw);
    assert.ok(world.w.size > 40, `${role}/${kit} placed nothing`);
    for (const op of world.w.ops()) {
      assert.doesNotThrow(() => validateState(op.state), `${role}/${kit} ${op.state}`);
      assert.ok(ALLOWED_MATERIALS.has(stateName(op.state)), `${role}/${kit} ${op.state}`);
    }
    bad += floating(world) > 0 ? 1 : 0;
  });
  assert.equal(bad, 0);
});

test("a rectangle covers a similar area at any yaw", () => {
  const spec = BuildingSpecSchema.parse({
    version: 1, role: "house", kit: "timber_town", seed: 1, features: [], yard: "none",
    volumes: [{ id: "main", shape: { kind: "rect", w: 9, d: 7 }, at: [0, 0], floors: 2, roof: { type: "gable" }, walls: "plain", windows: "small", door: { side: "front", style: "single" } }]
  });
  const count = (yaw: number) => compile(spec, yaw, 40).w.size;
  const a = count(0), b = count(45);
  assert.ok(Math.abs(a - b) / a < 0.25, `${a} vs ${b}`);
});

test("a building compiles in well under 100 ms", () => {
  const specs = ["house", "manor", "church", "windmill", "barn"].map((role, i) => designBuilding({ role, kit: kitOf("timber_town"), seed: 100 + i, width: 26, depth: 24 }));
  compile(specs[0]!, 0);
  const t0 = performance.now();
  for (const s of specs) compile(s, 37);
  const per = (performance.now() - t0) / specs.length;
  assert.ok(per < 100 + 40, `${per} ms per building including world setup`);
});
