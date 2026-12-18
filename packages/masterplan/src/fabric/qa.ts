import { mkdirSync, writeFileSync } from "node:fs";
import type { Bounds } from "../geo.js";
import { renderOpsIso, renderTopDown } from "../preview.js";
import { Rng } from "../rng.js";
import { VoxelWriter, type Op } from "../writer.js";
import { compileFabric, makeScene, type Scene } from "./fixture.js";
import { TREE_SPECIES, plantTree } from "./trees.js";

const OUT = process.env.MP_OUT ?? "/root/mp-preview/fabric";

/** Natural ground (and water) under the written blocks, so isometric crops do not float. */
function underlay(scene: Scene, ops: Op[], box: Bounds): Op[] {
  const top = new Map<number, number>();
  for (const o of ops) if (o.state !== "minecraft:air") top.set(o.x * 4096 + o.z, Math.max(top.get(o.x * 4096 + o.z) ?? -999, o.y));
  const out: Op[] = [];
  for (let x = box.minX; x <= box.maxX; x++) for (let z = box.minZ; z <= box.maxZ; z++) {
    const nat = scene.hf.groundAt(x, z), water = scene.hf.waterAt(x, z), t = scene.raster.targetAt(x, z) ?? nat;
    const written = top.get(x * 4096 + z);
    const surface = Math.max(t, nat);
    if (written === undefined || written < nat) out.push({ x, y: nat, z, state: "minecraft:grass_block[snowy=false]", layer: "terraform" });
    for (let y = nat - 3; y < Math.min(surface, nat) ; y++) out.push({ x, y, z, state: "minecraft:dirt", layer: "terraform" });
    for (let y = nat + 1; y < t; y++) out.push({ x, y, z, state: "minecraft:dirt", layer: "terraform" });
    if (water !== undefined) for (let y = nat + 1; y <= water; y++) out.push({ x, y, z, state: "minecraft:water[level=0]", layer: "terraform" });
  }
  return out;
}

export function renderScene(name: string, scene: Scene, crops: { name: string; box: Bounds; views?: ("ne" | "sw" | "nw" | "se")[]; size?: number }[] = [], scale = 4) {
  const t0 = Date.now();
  const w = compileFabric(scene);
  const ms = Date.now() - t0;
  const ops = w.ops();
  writeFileSync(`${OUT}/${name}-top.png`, renderTopDown(w, scene.window, { scale, hf: scene.hf }));
  for (const c of crops) {
    const sub = ops.filter(o => o.x >= c.box.minX && o.x <= c.box.maxX && o.z >= c.box.minZ && o.z <= c.box.maxZ);
    const all = [...underlay(scene, sub, c.box), ...sub];
    writeFileSync(`${OUT}/${name}-${c.name}.png`, renderOpsIso(all, { views: c.views ?? ["sw"], maxSize: c.size ?? 1100 }));
  }
  console.log(name, `${ms} ms`, `${ops.length} ops`);
  return w;
}

export function townScene(seed: number, kit: string) {
  const window = { minX: 0, minZ: 0, maxX: 159, maxZ: 159 };
  return makeScene({
    seed, kit, preset: "river", window,
    elements: [
      { type: "road", kind: "avenue", path: [[0, 90], [40, 72], [80, 88], [120, 62], [159, 72]], width: 9, lamps: "regular", curb: true, smooth: 0.8, priority: 60 },
      { type: "road", kind: "ring", path: [[80, 52], [112, 66], [112, 100], [80, 112], [48, 100], [48, 66]], closed: true, width: 5, lamps: "sparse", curb: true, smooth: 1, priority: 55 },
      { type: "road", kind: "lane", path: [[20, 10], [30, 40], [20, 70]], width: 3, lamps: "sparse", smooth: 0.9 },
      { type: "road", kind: "trail", path: [[140, 100], [150, 125], [135, 150]], width: 2, lamps: "none", smooth: 0.9 },
      { type: "plaza", poly: [[68, 78], [92, 76], [96, 92], [82, 100], [66, 94]], features: ["fountain", "benches", "lanterns", "trees"], priority: 70 },
      { type: "field", poly: [[8, 100], [40, 96], [44, 130], [10, 136]], crop: "wheat", angle: 15, fence: true },
      { type: "field", poly: [[46, 104], [75, 108], [72, 140], [48, 136]], crop: "carrots", angle: -40, hedge: true },
      { type: "park", poly: [[100, 8], [132, 12], [130, 40], [104, 38]], style: "formal", features: ["paths", "benches", "statue", "lanterns", "flowerbeds"] },
      { type: "grove", poly: [[6, 6], [60, 4], [66, 38], [30, 46], [4, 32]], species: ["oak", "birch", "dark_oak"], density: 0.5, clearings: 0.25 }
    ]
  });
}

export function wallScene(seed: number, kit: string, kind: "stone" | "palisade" | "hedge" | "retaining" | "rampart" = "stone", preset: "hills" | "plains" | "river" = "hills") {
  const window = { minX: 0, minZ: 0, maxX: 119, maxZ: 119 };
  const path = [[24, 30], [60, 18], [98, 30], [104, 64], [96, 98], [60, 106], [26, 96], [16, 62]];
  return makeScene({
    seed, kit, preset, window,
    elements: [
      { type: "wall", kind, path, closed: true, height: kind === "hedge" ? 3 : kind === "palisade" ? 6 : 9, thickness: kind === "palisade" ? 3 : 4, crenellated: true,
        towers: { spacing: 32, radius: 3, height: 13 }, gates: [{ at: 0.12, width: 7 }, { at: 0.62, width: 5 }] },
      { type: "road", kind: "street", path: [[0, 40], [30, 36], [60, 62], [120, 70]], width: 4, lamps: "sparse", curb: false, smooth: 0.8 }
    ]
  });
}

export function fullScene(seed: number, kit: string) {
  const window = { minX: 0, minZ: 0, maxX: 159, maxZ: 159 };
  return makeScene({
    seed, kit, preset: "plains", window,
    river: { path: [[150, -10], [144, 40], [148, 80], [141, 120], [146, 170]], width: 9, depth: 4 },
    elements: [
      { type: "road", kind: "avenue", path: [[0, 90], [40, 72], [80, 88], [120, 62], [159, 72]], width: 9, lamps: "regular", curb: true, smooth: 0.8, priority: 60 },
      { type: "road", kind: "ring", path: [[80, 56], [110, 68], [110, 100], [80, 112], [50, 100], [50, 68]], closed: true, width: 5, lamps: "sparse", curb: true, smooth: 1, priority: 55 },
      { type: "road", kind: "lane", path: [[20, 10], [30, 40], [20, 70]], width: 3, lamps: "sparse", smooth: 0.9 },
      { type: "road", kind: "lane", path: [[124, 100], [140, 118], [159, 126]], width: 3, lamps: "sparse", smooth: 0.9 },
      { type: "road", kind: "trail", path: [[96, 56], [88, 30], [100, 6]], width: 2, lamps: "none", smooth: 0.9 },
      { type: "plaza", poly: [[66, 78], [94, 76], [98, 92], [82, 100], [64, 94]], features: ["fountain", "market", "benches", "lanterns", "trees"], priority: 70 },
      { type: "field", poly: [[6, 100], [40, 96], [44, 132], [8, 138]], crop: "wheat", angle: 15, fence: true },
      { type: "field", poly: [[46, 118], [76, 120], [72, 150], [48, 146]], crop: "carrots", angle: -40, hedge: true },
      { type: "field", poly: [[80, 122], [112, 118], [118, 150], [84, 154]], crop: "orchard", angle: 20 },
      { type: "field", poly: [[118, 128], [134, 126], [136, 150], [120, 152]], crop: "vineyard", angle: -12, fence: true },
      { type: "field", poly: [[6, 142], [40, 140], [42, 158], [8, 158]], crop: "pumpkin", angle: 70 },
      { type: "park", poly: [[100, 8], [132, 12], [130, 44], [104, 42]], style: "formal", features: ["paths", "benches", "statue", "lanterns", "flowerbeds"] },
      { type: "grove", poly: [[6, 6], [60, 4], [66, 38], [30, 46], [4, 32]], species: ["oak", "birch", "dark_oak"], density: 0.5, clearings: 0.25 }
    ]
  });
}

export function bridgeScene(seed: number, kit: string) {
  const window = { minX: 0, minZ: 0, maxX: 119, maxZ: 119 };
  return makeScene({
    seed, kit, preset: "plains", window,
    river: { path: [[-10, 60], [30, 56], [70, 66], [130, 58]], width: 12, depth: 5 },
    elements: [
      { type: "road", kind: "avenue", path: [[16, 0], [26, 50], [34, 72], [30, 119]], width: 9, lamps: "regular", curb: true, smooth: 0.8, priority: 60 },
      { type: "road", kind: "street", path: [[60, 0], [62, 50], [68, 80], [60, 119]], width: 5, lamps: "sparse", curb: true, smooth: 0.8 },
      { type: "road", kind: "lane", path: [[96, 0], [100, 50], [96, 119]], width: 3, lamps: "sparse", smooth: 0.8 },
      { type: "plaza", poly: [[102, 76], [116, 74], [118, 90], [104, 92]], surface: "dock", features: [], priority: 50 }
    ]
  });
}

export function parkScene(seed: number, kit: string) {
  const window = { minX: 0, minZ: 0, maxX: 119, maxZ: 79 };
  return makeScene({
    seed, kit, preset: "plains", window,
    elements: [
      { type: "park", poly: [[4, 4], [38, 6], [40, 36], [6, 38]], style: "formal", features: ["paths", "benches", "statue", "lanterns", "flowerbeds"] },
      { type: "park", poly: [[44, 6], [78, 4], [80, 38], [46, 40]], style: "garden", features: ["paths", "benches", "flowerbeds", "gazebo", "lanterns"] },
      { type: "park", poly: [[84, 6], [116, 8], [114, 40], [86, 38]], style: "wild", features: ["pond_bed", "paths", "benches"] },
      { type: "park", poly: [[4, 44], [40, 46], [38, 76], [6, 74]], style: "cemetery", features: ["paths", "statue"] },
      { type: "field", poly: [[46, 46], [78, 44], [80, 76], [48, 76]], crop: "meadow", angle: 30 },
      { type: "plaza", poly: [[88, 48], [116, 46], [114, 76], [90, 76]], features: ["monument", "market", "well", "benches", "lanterns", "trees"] }
    ]
  });
}

export function renderTrees(seed: number) {
  const sizes = [0.15, 0.4, 0.7, 1];
  TREE_SPECIES.forEach((sp, row) => {
    const win = { minX: 0, minZ: 0, maxX: sizes.length * 26, maxZ: 28 };
    const w = new VoxelWriter(win);
    w.layer = "detail";
    for (let x = win.minX; x <= win.maxX; x++) for (let z = win.minZ; z <= win.maxZ; z++) w.set(x, 64, z, "minecraft:grass_block[snowy=false]");
    sizes.forEach((size, col) => plantTree(w, sp, 13 + col * 26, 64, 14, new Rng(seed * 1000 + row * 31 + col), size));
    writeFileSync(`${OUT}/tree-${sp}.png`, renderOpsIso(w.ops(), { views: ["sw"], maxSize: 1400 }));
  });
}

if (process.argv[1]?.endsWith("qa.js")) {
  mkdirSync(OUT, { recursive: true });
  const which = process.argv[2] ?? "town";
  if (which === "trees") renderTrees(Number(process.argv[3] ?? 3));
  if (which === "bridge") {
    const kit = process.argv[3] ?? "gothic_stone";
    renderScene(`bridge-${kit}`, bridgeScene(Number(process.argv[4] ?? 5), kit), [
      { name: "avenue", box: { minX: 8, minZ: 40, maxX: 48, maxZ: 80 }, views: ["se"] },
      { name: "avenue2", box: { minX: 8, minZ: 40, maxX: 48, maxZ: 80 }, views: ["nw"] },
      { name: "street", box: { minX: 46, minZ: 44, maxX: 86, maxZ: 84 }, views: ["se"] },
      { name: "lane", box: { minX: 82, minZ: 44, maxX: 119, maxZ: 94 }, views: ["sw"] }
    ], 6);
  }
  if (which === "park") renderScene("parks", parkScene(Number(process.argv[3] ?? 5), process.argv[4] ?? "timber_town"), [
    { name: "formal", box: { minX: 0, minZ: 0, maxX: 44, maxZ: 42 }, views: ["sw"] },
    { name: "garden", box: { minX: 40, minZ: 0, maxX: 84, maxZ: 42 }, views: ["sw"] },
    { name: "wild", box: { minX: 80, minZ: 0, maxX: 119, maxZ: 42 }, views: ["sw"] },
    { name: "cemetery", box: { minX: 0, minZ: 40, maxX: 44, maxZ: 79 }, views: ["sw"] },
    { name: "plaza", box: { minX: 84, minZ: 42, maxX: 119, maxZ: 79 }, views: ["sw"] }
  ], 6);
  if (which === "town") renderScene("town", townScene(7, "timber_town"), [{ name: "plaza", box: { minX: 60, minZ: 70, maxX: 105, maxZ: 105 } }]);
  if (which === "full") {
    const kit = process.argv[3] ?? "timber_town", seed = Number(process.argv[4] ?? 7);
    renderScene(`full-${kit}`, fullScene(seed, kit), [
      { name: "plaza", box: { minX: 58, minZ: 68, maxX: 104, maxZ: 108 }, views: ["sw"] },
      { name: "fields", box: { minX: 0, minZ: 96, maxX: 80, maxZ: 159 }, views: ["se"] },
      { name: "park", box: { minX: 96, minZ: 0, maxX: 159, maxZ: 48 }, views: ["sw"] },
      { name: "grove", box: { minX: 0, minZ: 0, maxX: 70, maxZ: 50 }, views: ["sw"] }
    ], 5);
  }
  if (which === "wall") {
    for (const kind of ["stone", "palisade", "hedge", "retaining", "rampart"] as const) {
      renderScene(`wall-${kind}`, wallScene(5, kind === "palisade" ? "nordic" : "gothic_stone", kind), [
        { name: "gate", box: { minX: 20, minZ: 10, maxX: 60, maxZ: 40 }, views: ["sw"] },
        { name: "tower", box: { minX: 80, minZ: 20, maxX: 115, maxZ: 60 }, views: ["se"] }
      ], 5);
    }
  }
}
