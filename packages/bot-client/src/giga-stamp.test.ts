import test from "node:test";
import assert from "node:assert/strict";
import { validateState } from "@festas/city-planner";
import { ARCHETYPE_IDS, fitPlan, generatePlan, Heightfield } from "@festas/masterplan";
import { decodeStamp } from "@festas/shared";
import { scanColumn } from "./giga/read.js";
import { makeTiles, pickTile, tileRect } from "./giga/packages.js";
import { stampRequest, stampTile, terrainReader, tileSettled } from "./giga/stamp.js";

const terrain = (preset: "hills" | "coast" | "flat" | "forest", size = 320, seed = 7) =>
  Heightfield.synthetic({ seed, minX: -size / 2, minZ: -size / 2, width: size, depth: size, preset });

test("the terrain model reads back as the surveyed ground, water and canopy", () => {
  const hf = terrain("coast", 200, 3);
  const reader = terrainReader(hf);
  let trees = 0, wet = 0;
  for (let x = -95; x < 95; x += 7) for (let z = -95; z < 95; z += 5) {
    const column = scanColumn(reader, x, z, hf.groundAt(x, z));
    assert.notEqual(column, "unloaded");
    if (column === "unloaded") continue;
    assert.equal(column.ground, hf.groundAt(x, z), `ground at ${x},${z}`);
    // The synthetic shoreline has columns whose "water" is level with the ground: no water block, as in a real scan.
    const surface = hf.waterAt(x, z);
    const water = surface !== undefined && surface > hf.groundAt(x, z) ? surface : undefined;
    assert.equal(column.water, water, `water at ${x},${z}`);
    if (water !== undefined) { wet++; continue; }
    if (hf.canopyAt(x, z) > 0) { trees++; assert.equal(column.canopy, hf.canopyAt(x, z), `canopy at ${x},${z}`); }
    else assert.ok(column.canopy <= 1, "only the layer of ground cover");
  }
  assert.ok(trees > 5 && wet > 5, `${trees} tree columns, ${wet} wet columns`);
  assert.equal(reader.block(500, 70, 500), undefined, "outside the survey nothing is known");
});

test("the ground follows the biome: sand in deserts, grass with snow on top in snowy plains, no ground cover on bare stone", () => {
  const hf = new Heightfield(0, 0, 8, 8);
  hf.set(1, 1, 70, undefined, "minecraft:desert");
  hf.set(2, 1, 70, undefined, "minecraft:snowy_plains");
  hf.set(3, 1, 70, undefined, "minecraft:stony_peaks");
  hf.set(4, 1, 70, undefined, "minecraft:plains");
  const reader = terrainReader(hf);
  assert.equal(reader.block(1, 70, 1), "minecraft:sand");
  assert.equal(reader.block(1, 71, 1), "minecraft:air");
  assert.equal(reader.block(2, 70, 1), "minecraft:grass_block");
  assert.equal(reader.block(2, 71, 1), "minecraft:snow");
  assert.equal(reader.block(3, 70, 1), "minecraft:stone");
  assert.equal(reader.block(3, 71, 1), "minecraft:air");
  assert.equal(reader.block(4, 71, 1), "minecraft:short_grass");
  assert.equal(reader.block(4, 66, 1), "minecraft:stone", "below the soil it is rock");
});

const planFor = (archetype: string, hf: Heightfield, seed: number) => {
  const plan = generatePlan(archetype, { seed, hf, center: [0, 0], radius: 130, kit: "timber_town", name: "Probe", concept: "probe" });
  return fitPlan(plan, hf);
};

test("a stamp is the whole tile in apply order, made of valid states inside the tile", () => {
  const hf = terrain("hills", 360, 11);
  const { plan, raster } = planFor(ARCHETYPE_IDS[0]!, hf, 5);
  const tiles = makeTiles(raster);
  const rect = tileRect(tiles, pickTile(tiles, [0, 0], [0, 0])!);
  const tile = stampTile({ plan, raster, hf, rect });
  assert.equal(tile.kind, "ready");
  if (tile.kind !== "ready") return;
  assert.ok(tile.blocks.length > 500, `${tile.blocks.length} blocks`);
  for (const block of tile.blocks) {
    assert.doesNotThrow(() => validateState(block.state), block.state);
    assert.ok(block.position[0] >= rect.minX && block.position[0] <= rect.maxX && block.position[2] >= rect.minZ && block.position[2] <= rect.maxZ);
  }
  // Clearing runs top-down before anything is placed on the same column, so nothing is left hanging.
  const firstSolid = tile.blocks.findIndex(b => b.state !== "minecraft:air");
  const lastAirBeforeSolids = tile.blocks.slice(0, Math.max(1, firstSolid)).filter(b => b.state === "minecraft:air");
  for (let n = 1; n < lastAirBeforeSolids.length; n++) {
    const a = lastAirBeforeSolids[n - 1]!.position, b = lastAirBeforeSolids[n]!.position;
    if (a[0] === b[0] && a[2] === b[2]) assert.ok(b[1] <= a[1], "air runs top-down within a column");
  }
  const request = stampRequest("world", tile.blocks, 1_700_000_000_000);
  assert.equal(request.operation, "build.stamp");
  assert.equal(request.count, tile.blocks.length);
  assert.deepEqual(decodeStamp(request).map(b => [b.position, b.state]), tile.blocks.map(b => [b.position, b.state]), "the bridge applies the order it was sent");
});

test("ground cover is cleared where the plan lays its surface, so no grass tufts grow through plazas and floors", () => {
  const hf = terrain("flat", 360, 2);
  const { plan, raster } = planFor(ARCHETYPE_IDS[1]!, hf, 8);
  const tiles = makeTiles(raster);
  const rect = tileRect(tiles, pickTile(tiles, [0, 0], [0, 0])!);
  const tile = stampTile({ plan, raster, hf, rect });
  assert.equal(tile.kind, "ready");
  if (tile.kind !== "ready") return;
  const ground = hf.groundAt(0, 0);
  const cleared = tile.blocks.filter(b => b.state === "minecraft:air" && b.position[1] === ground + 1);
  assert.ok(cleared.length > 50, `${cleared.length} ground-cover cells cleared above the surface`);
});

test("a tile counts as settled unless the bridge refused a real share of it", () => {
  assert.ok(tileSettled({ applied: 9_000, skipped: 100, refused: 0 }, 9_100));
  assert.ok(tileSettled({ applied: 9_000, skipped: 100, refused: 7 }, 9_107), "a handful of stubborn blocks is fine");
  assert.ok(!tileSettled({ applied: 9_000, skipped: 100, refused: 400 }, 9_500));
  assert.ok(!tileSettled({ applied: 100, skipped: 0, refused: 0, failed: "TIMEOUT" }, 9_500), "an error is never settled");
});
