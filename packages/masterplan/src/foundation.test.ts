import test from "node:test";
import assert from "node:assert/strict";
import { validateState } from "@festas/city-planner";
import { Rng, hash, seedOf } from "./rng.js";
import { Path, convexHull, insetPolygon, pointInPolygon, polygonArea, rasterPolygon, rectPolygon, type V2 } from "./geo.js";
import { Heightfield } from "./terrain.js";
import { PlanRaster } from "./raster.js";
import { VoxelWriter } from "./writer.js";
import { planColumn, type WorldProbe } from "./terraform.js";
import { stair, slab } from "./prims.js";
import { ALLOWED_MATERIALS, KITS } from "./materials.js";

test("generators are deterministic per seed and independent after a fork", () => {
  const a = new Rng(42), b = new Rng(42);
  assert.deepEqual(Array.from({ length: 8 }, () => a.next()), Array.from({ length: 8 }, () => b.next()));
  assert.notEqual(new Rng(43).next(), new Rng(42).next());
  assert.equal(hash(7, 1, 2, 3), hash(7, 1, 2, 3));
  assert.notEqual(hash(7, 1, 2, 3), hash(7, 1, 3, 2));
  assert.equal(seedOf("Eichenfurt"), seedOf("Eichenfurt"));
  const r = new Rng(9);
  for (let i = 0; i < 500; i++) { const n = r.int(3, 6); assert.ok(n >= 3 && n <= 6 && Number.isInteger(n)); }
});

test("polygon helpers agree with elementary geometry", () => {
  const square: V2[] = rectPolygon({ minX: 0, minZ: 0, maxX: 10, maxZ: 10 });
  assert.equal(polygonArea(square), 100);
  assert.ok(pointInPolygon([5, 5], square) && !pointInPolygon([11, 5], square));
  let cells = 0;
  rasterPolygon(square, () => cells++);
  assert.ok(Math.abs(cells - 100) <= 12, `${cells} cells`);
  const hull = convexHull([[0, 0], [4, 0], [4, 4], [0, 4], [2, 2], [1, 3]]);
  assert.equal(hull.length, 4);
  const inset = insetPolygon(square, 2)!;
  assert.ok(Math.abs(polygonArea(inset) - 36) < 1);
  const path = new Path([[0, 0], [3, 4], [3, 10]]);
  assert.equal(path.length, 11);
  assert.deepEqual(path.at(5).point, [3, 4]);
  assert.equal(path.nearest([5, 7]).side, -1);
});

test("terrain and raster survive serialisation unchanged", () => {
  const hf = Heightfield.synthetic({ seed: 5, minX: -50, minZ: 20, width: 100, depth: 80, preset: "coast" });
  const copy = Heightfield.deserialize(hf.serialize());
  for (const [x, z] of [[-50, 20], [0, 60], [49, 99], [10, 33]] as const) {
    assert.equal(copy.groundAt(x, z), hf.groundAt(x, z));
    assert.equal(copy.waterAt(x, z), hf.waterAt(x, z));
    assert.equal(copy.biomeAt(x, z), hf.biomeAt(x, z));
  }
  const again = Heightfield.synthetic({ seed: 5, minX: -50, minZ: 20, width: 100, depth: 80, preset: "coast" });
  assert.equal(again.groundAt(0, 60), hf.groundAt(0, 60));
  const raster = new PlanRaster({ minX: 10, minZ: 10, maxX: 40, maxZ: 30 });
  raster.target[raster.index(12, 14)] = 71;
  raster.setSurface(12, 14, "street", 3);
  const restored = PlanRaster.deserialize(raster.serialize());
  assert.equal(restored.targetAt(12, 14), 71);
  assert.equal(restored.surfaceAt(12, 14), "street");
  assert.equal(restored.ownerAt(12, 14), 3);
  assert.equal(restored.targetAt(13, 14), undefined);
});

test("unmeasured columns inherit the nearest measurement but stay flagged as unknown", () => {
  const hf = new Heightfield(0, 0, 40, 40);
  hf.set(5, 5, 70, undefined, "minecraft:plains");
  hf.set(35, 35, 90, undefined, "minecraft:plains");
  hf.fillUnknown();
  assert.equal(hf.groundAt(6, 6), 70);
  assert.equal(hf.groundAt(34, 34), 90);
  assert.ok(!hf.isKnown(6, 6) && hf.isKnown(5, 5));
});

test("settling keeps what Paper would refuse out of the buffer: no paths under solid blocks, no candles on bottom slabs", () => {
  const w = new VoxelWriter({ minX: 0, minZ: 0, maxX: 15, maxZ: 15 });
  w.layer = "fabric";
  w.set(1, 70, 1, "dirt_path"); w.set(1, 71, 1, stair("cobblestone_stairs", "east", "bottom"));
  w.set(2, 70, 1, "dirt_path"); w.set(2, 71, 1, "oak_fence_gate[facing=north,open=false,in_wall=false,powered=false]");
  w.set(3, 70, 1, "farmland[moisture=7]"); w.set(3, 71, 1, "wheat[age=7]");
  w.set(4, 70, 1, "farmland[moisture=7]"); w.set(4, 71, 1, "stone_bricks");
  w.layer = "structure";
  w.set(6, 70, 6, slab("spruce_slab", "bottom")); w.set(6, 71, 6, "candle[candles=1,lit=false,waterlogged=false]");
  w.set(7, 70, 6, slab("spruce_slab", "top")); w.set(7, 71, 6, "candle[candles=1,lit=false,waterlogged=false]");
  w.set(8, 70, 6, slab("spruce_slab", "bottom")); w.set(8, 71, 6, "lantern[hanging=true,waterlogged=false]");
  assert.equal(w.settle(), 3);
  assert.equal(w.get(1, 70, 1), "minecraft:dirt", "a path under stairs cannot exist");
  assert.equal(w.get(2, 70, 1), "minecraft:dirt_path", "a fence gate is allowed above a path");
  assert.match(w.get(3, 70, 1)!, /^minecraft:farmland/, "crops are not solid");
  assert.equal(w.get(4, 70, 1), "minecraft:dirt", "farmland under stone bricks cannot exist");
  assert.match(w.get(6, 70, 6)!, /type=top/, "the slab under a candle becomes a top slab");
  assert.match(w.get(7, 70, 6)!, /type=top/);
  assert.match(w.get(8, 70, 6)!, /type=bottom/, "a hanging lantern does not stand on the slab");
  assert.equal(w.ops().find(o => o.x === 6 && o.y === 70)!.layer, "structure", "the layer is kept");
  assert.equal(w.settle(), 0, "settling is idempotent");
});

test("the writer clips to its window, respects keep and derives stair shapes and fence links", () => {
  const w = new VoxelWriter({ minX: 0, minZ: 0, maxX: 15, maxZ: 15 });
  assert.equal(w.set(-1, 70, 3, "stone"), false);
  assert.equal(w.set(3, 70, 3, "stone"), true);
  assert.equal(w.set(3, 70, 3, "dirt", true), false);
  assert.equal(w.get(3, 70, 3), "minecraft:stone");
  w.layer = "fabric";
  w.set(3, 71, 3, "dirt");
  assert.deepEqual(w.ops().map(o => o.layer), ["fabric", "structure"], "ground fabric is laid before structures");
  w.set(8, 70, 8, stair("oak_stairs", "east", "bottom"));
  w.set(9, 70, 8, stair("oak_stairs", "north", "bottom"));
  w.set(4, 70, 12, "oak_fence");
  w.set(5, 70, 12, "oak_fence");
  w.connect();
  assert.match(w.get(8, 70, 8)!, /shape=/);
  assert.match(w.get(4, 70, 12)!, /east=true/);
  assert.match(w.get(4, 70, 12)!, /west=false/);
  for (const op of w.ops()) assert.doesNotThrow(() => validateState(op.state), op.state);
  assert.ok(slab("oak_slab", "top").includes("type=top"));
});

const column = (layers: Record<number, string>, floor = 40): WorldProbe => ({
  block: (_x, y) => y in layers ? layers[y] : y < floor ? "minecraft:stone" : "minecraft:air"
});

test("terraforming cuts down top-down, fills up with soil and leaves other people's builds alone", () => {
  const hill = column({ 65: "minecraft:grass_block", 64: "minecraft:dirt", 63: "minecraft:dirt", 62: "minecraft:stone", 61: "minecraft:stone" }, 61);
  const cut = planColumn({ block: (x, y, z) => y > 65 ? "minecraft:air" : hill.block(x, y, z) }, 0, 0, 62, undefined, 66);
  assert.equal(cut.outcome, "ok");
  assert.equal(cut.ground, 65);
  const air = cut.ops.filter(o => o.state === "minecraft:air").map(o => o.y);
  assert.deepEqual(air, [...air].sort((a, b) => b - a), "removal goes top-down");
  assert.ok(Math.min(...air) >= 63 && Math.max(...air) === 65);
  assert.ok(cut.ops.some(o => o.y === 62 && o.state === "minecraft:grass_block"), "a shallow cut into stone is grassed over");

  const valley = column({ 50: "minecraft:grass_block", 49: "minecraft:dirt", 48: "minecraft:dirt" }, 48);
  const fill = planColumn({ block: (x, y, z) => y > 50 ? "minecraft:air" : valley.block(x, y, z) }, 0, 0, 56, undefined, 58);
  assert.equal(fill.outcome, "ok");
  assert.deepEqual(fill.ops.map(o => o.y).sort((a, b) => a - b), [51, 52, 53, 54, 55, 56]);
  assert.equal(fill.ops.find(o => o.y === 56)!.state, "minecraft:grass_block");
  assert.ok(fill.ops.filter(o => o.y < 53).every(o => o.state === "minecraft:stone"), "deep fill is stone, not dirt");

  const trees = planColumn({ block: (_x, y) => y === 70 ? "minecraft:oak_leaves" : y === 69 || y === 68 ? "minecraft:oak_log" : y === 67 ? "minecraft:grass_block" : y < 67 ? "minecraft:dirt" : "minecraft:air" },
    0, 0, 67, undefined, 72);
  assert.deepEqual(trees.ops.map(o => o.y), [70, 69, 68]);

  assert.equal(planColumn({ block: (_x, y) => y === 64 ? "minecraft:oak_planks" : y < 64 ? "minecraft:dirt" : "minecraft:air" }, 0, 0, 64, undefined, 66).outcome, "artificial");
  assert.equal(planColumn({ block: (_x, y) => y === 64 ? "minecraft:water" : y < 64 ? "minecraft:dirt" : "minecraft:air" }, 0, 0, 64, undefined, 66).outcome, "wet");
  assert.equal(planColumn({ block: () => undefined }, 0, 0, 64, undefined, 66).outcome, "unloaded");
});

test("every style kit stays inside the bridge allowlist", () => {
  assert.ok(Object.keys(KITS).length >= 12);
  for (const name of ALLOWED_MATERIALS) assert.doesNotThrow(() => validateState(`minecraft:${name}`), name);
});
