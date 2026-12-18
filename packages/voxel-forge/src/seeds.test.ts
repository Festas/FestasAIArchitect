import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  csgDifference, csgIntersection, csgUnion, facingState, generateSeed, quadraticBezier, sdfBox, sdfSphere,
  inspectVoxelPlan, SEED_ARCHETYPES, VoxelBuilder, walkPath, executeSkill, SKILL_EXAMPLES, weather
} from "./index.js";

test("the seed registry generates valid non-empty plans with unique integer coordinates", () => {
  for (const seed of SEED_ARCHETYPES) {
    const plan = generateSeed({
      id: `test-${seed.kind}`,
      kind: seed.kind,
      ...(seed.kind === "bridge" ? { supportFloors: [-12, -9] } : {})
    });
    assert.ok(plan.blocks.length > 10, seed.kind);
    assert.ok(plan.blocks.every(block => block.position.every(Number.isSafeInteger)), seed.kind);
    assert.equal(new Set(plan.blocks.map(block => block.position.join(","))).size, plan.blocks.length, seed.kind);
    assert.ok(plan.blocks.every(block => /^[a-z0-9_.-]+:[a-z0-9_./-]+(?:\[[a-z0-9_.,=-]+\])?$/.test(block.state)));
    assert.ok(plan.blocks.every(block => !block.state.endsWith(":water")));
    assert.equal(inspectVoxelPlan(plan).malformedStates, 0, seed.kind);
  }
});

test("SDF, CSG and spline primitives produce stable signed distances and bounded points", () => {
  assert.equal(sdfSphere([0, 0, 0], [0, 0, 0], 2), -2);
  assert.equal(sdfBox([0, 0, 0], [0, 0, 0], [1, 1, 1]), -1);
  assert.equal(csgUnion(-1, 2), -1);
  assert.equal(csgIntersection(-1, 2), 2);
  assert.equal(csgDifference(-1, 2), -1);
  const curve = quadraticBezier([0, 0, 0], [2, 4, 0], [4, 0, 0], 4);
  assert.equal(curve.length, 5);
  assert.deepEqual(curve[2], [2, 2, 0]);
  assert.throws(() => quadraticBezier([0, 0, 0], [1, 1, 1], [2, 2, 2], 9_000), /Bezier/);
});

test("ship hull geometry is placed below the explicit waterline", () => {
  const waterlineY = 37;
  const ship = generateSeed({ id: "waterline-test", kind: "ship", waterlineY });
  const hull = ship.blocks.filter(block => block.state === "minecraft:spruce_planks");
  assert.ok(hull.some(block => block.position[1] < waterlineY));
  assert.ok(hull.some(block => block.position[1] === waterlineY + 1));
  assert.ok(ship.blocks.filter(block => block.state.includes("white_wool")).length > 60);
  assert.ok(new Set(ship.blocks.filter(b => b.state.includes("white_wool")).map(b => b.position[1])).size >= 5);
  const boat = generateSeed({ id: "fishing", kind: "boat", waterlineY });
  assert.ok(boat.blocks.length < ship.blocks.length);
  assert.ok(boat.blocks.some(b => b.position[1] < waterlineY));
});

test("block-state facing helper preserves sorted properties and rejects malformed states", () => {
  assert.equal(facingState("minecraft:oak_stairs[half=top]", "east"),
    "minecraft:oak_stairs[facing=east,half=top]");
  assert.throws(() => facingState("minecraft:oak_stairs[invalid]", "north"));
  assert.throws(() => facingState("minecraft:stone", "north"));
});

test("inspection catches valid but incorrectly oriented roof, slab, timber and fence states", () => {
  const built = new VoxelBuilder("canopy","shop")
    .set([1,0,0],"minecraft:oak_log[axis=x]").set([2,0,0],"minecraft:oak_stairs[facing=north,half=top]")
    .set([3,0,0],"minecraft:oak_slab[type=top]").set([4,0,0],"minecraft:oak_fence[west=true]").finish();
  const intended = ["oak_log[axis=z]","oak_stairs[facing=south,half=top]","oak_slab[type=bottom]","oak_fence[west=false]"];
  const report = inspectVoxelPlan(built,{ reference:built.blocks.map((b,i) => ({...b,state:`minecraft:${intended[i]}`})) });
  assert.equal(report.malformedStates,0);
  assert.equal(report.orientationMismatches,4);
  assert.ok(!report.passed);
  assert.ok(inspectVoxelPlan(built,{reference:built.blocks}).passed);
});

test("seed dimensions and support elevations are validated", () => {
  assert.throws(() => generateSeed({ id: "too-wide", kind: "house", width: 65 }), /width/);
  assert.throws(() => generateSeed({ id: "bad-bridge", kind: "bridge", supportFloors: [2, -1] }), /support floor/);
});

test("aerial builds still require connected cables, hulls, engines and wings", () => {
  for (const kind of ["ship", "balloon", "aircraft", "spaceship", "airship"] as const) {
    const plan = generateSeed({ id: `inspect-${kind}`, kind });
    const report = inspectVoxelPlan(plan, { allowFloating: true });
    assert.equal(report.passed, true, `${kind}: ${report.issues.join(",")}`);
    plan.blocks.push({ position: [100,8,0], state: "minecraft:stone" });
    assert.equal(inspectVoxelPlan(plan, { allowFloating: true }).passed, false);
  }
});

test("fields root crops on farmland; expert homes and churches include usable interiors and framing", () => {
  const field = generateSeed({ id: "grain", kind: "farm" });
  const map = new Map(field.blocks.map(b => [String(b.position), b.state]));
  const crops = field.blocks.filter(b => b.state.includes("wheat"));
  assert.ok(crops.length > 25);
  for (const { position: [x,y,z] } of crops) assert.match(map.get(`${x},${y-1},${z}`)!, /farmland/);
  const house = generateSeed({ id: "guild", kind: "house", floors: 3 });
  assert.ok(house.blocks.some(b => b.state.includes("ladder")));
  assert.ok(house.blocks.filter(b => b.state.includes("_stairs")).length > 25);
  const church = generateSeed({ id: "abbey", kind: "church", height: 40 });
  assert.ok(church.dimensions.y >= 40 && church.blocks.some(b => b.state.includes("stained_glass")));
  assert.ok(weather(house, 44, 0.6).blocks.length < house.blocks.length);
});

test("CPU inspection rejects invalid flower beds and incomplete tall foliage, but permits surveyed ground outside the mask", () => {
  const bed = new VoxelBuilder("bank","park")
    .set([0,0,0],"minecraft:gravel").set([0,1,0],"minecraft:blue_orchid")
    .set([1,0,0],"minecraft:moss_block").set([1,1,0],"minecraft:large_fern[half=lower]")
    .set([2,1,0],"minecraft:fern");
  assert.equal(inspectVoxelPlan(bed.finish()).malformedStates,2);
  bed.set([0,0,0],"minecraft:coarse_dirt").set([1,2,0],"minecraft:large_fern[half=upper]");
  assert.ok(inspectVoxelPlan(bed.finish()).passed);
  bed.carve([2,0,0]);
  assert.equal(inspectVoxelPlan(bed.finish()).malformedStates,1,"an explicit air target is not unmodelled terrain");
});

test("suspended bridge lands on the surveyed bed at each pier and its deck is walkable", () => {
  const bridge = generateSeed({ id: "span", kind: "bridge", span: 21, width: 5, style: "suspension",
    bed: Array.from({ length: 21 }, (_, n) => -5 - n) });
  assert.ok(bridge.blocks.some(b => String(b.position) === "0,-25,10"));
  assert.ok(bridge.blocks.some(b => b.state.includes("chain")));
  assert.equal(walkPath(bridge, [0,1,-10], [0,1,10])?.length, 21);
  assert.equal(inspectVoxelPlan(bridge, { ground: (_x,z) => -15-z }).passed, true);
});

test("excavation leaves both portals open; terrain grading cuts highs and fills lows", () => {
  for (const kind of ["mine","tunnel","cavern"] as const) {
    const gallery = generateSeed({ id:`ramp-${kind}`,kind,width:kind === "cavern" ? 13 : 7,length:17,height:6,entranceDepth:6 });
    const inspection = inspectVoxelPlan(gallery,{routes:[[[0,1,-8],[0,1,8]]]});
    assert.equal(inspection.passed,true,`${kind}: ${inspection.issues}`);
    assert.ok(walkPath(gallery,[0,1,-8],[0,1,8])?.some(p => p[1] === -5));
  }
  const tunnel = generateSeed({ id: "mines", kind: "tunnel", width: 9, length: 25 });
  for (const z of [-12, 12]) assert.ok(tunnel.blocks.some(b => String(b.position) === `0,1,${z}` && b.state === "minecraft:air"));
  assert.equal(walkPath(tunnel, [0,1,-12], [0,1,12])?.length, 25);
  const grade = generateSeed({ id: "hills", kind: "grader", width: 15, length: 15,
    terrain: Array.from({ length: 225 }, (_, k) => k % 15 - 7) });
  assert.ok(grade.blocks.some(b => b.state === "minecraft:air"));
  assert.ok(grade.blocks.some(b => b.position[1] < 0 && b.state === "minecraft:dirt"));
});

test("3D A* uses ladder links and headroom, and structural critique catches bad states and ungrounded fragments", () => {
  const b = new VoxelBuilder("tower", "house").box([0,0,0], [4,0,0], "minecraft:stone")
    .box([0,4,0], [3,4,0], "minecraft:oak_planks").line([4,1,0], [4,5,0], "minecraft:ladder[facing=north]");
  assert.ok(walkPath(b.finish(), [0,1,0], [0,5,0]));
  b.set([2,2,0], "minecraft:stone");
  assert.equal(walkPath(b.finish(), [0,1,0], [0,5,0]), undefined);
  const plan = b.set([3,6,0], "minecraft:oak_door[half=upper]").finish();
  plan.blocks.push({ position: [2,1,0], state: "minecraft:oak_log[axis=north]" });
  const report = inspectVoxelPlan(plan, { requireGroundContact: true, ground: () => -10 });
  assert.ok(report.malformedStates >= 2 && report.issues.includes("no_ground_contact"));
  assert.ok(report.darkWalkable > 0);
});

test("tool exemplars replay with parameters; the interpreter rejects commands and expansion bombs", () => {
  for (const sample of SKILL_EXAMPLES) {
    const plan = executeSkill(sample, 1);
    assert.deepEqual(executeSkill(sample, 1), plan);
    assert.ok(plan.blocks.length > 60);
    assert.equal(inspectVoxelPlan(plan, { requireGroundContact: true }).passed, true, sample.id);
    assert.notDeepEqual(executeSkill(sample, 2).blocks, plan.blocks);
  }
  assert.throws(() => executeSkill({ ...SKILL_EXAMPLES[0], script: "command" }, 1));
  assert.throws(() => executeSkill({ ...SKILL_EXAMPLES[0], parts: [{ shape: "shell", material: "stone", center: [0,0,0],
    size: [500,500,500] }] }, 1));
});
