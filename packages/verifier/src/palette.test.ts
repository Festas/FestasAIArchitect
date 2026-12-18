import assert from "node:assert/strict";
import test from "node:test";
import { materialFamily, paletteHints, paletteReport, toOkLab } from "./palette.js";

const repeat = (state: string, count: number) => Array.from({ length: count }, () => ({ state }));

test("OkLab matches the reference values for white, black and a saturated red", () => {
  const [whiteL, whiteA, whiteB] = toOkLab([255, 255, 255]);
  assert.ok(Math.abs(whiteL - 1) < 1e-3 && Math.abs(whiteA) < 1e-3 && Math.abs(whiteB) < 1e-3);
  assert.deepEqual(toOkLab([0, 0, 0]).map(value => Math.round(value * 1e4) / 1e4), [0, 0, 0]);
  const [L, a, b] = toOkLab([255, 0, 0]);
  assert.ok(Math.abs(L - 0.628) < 2e-3 && Math.abs(a - 0.2249) < 2e-3 && Math.abs(b - 0.1258) < 2e-3);
});

test("stairs, slabs and full blocks of one stone or wood are one material", () => {
  assert.equal(materialFamily("minecraft:stone_brick_stairs[facing=north]"), materialFamily("minecraft:stone_bricks"));
  assert.equal(materialFamily("minecraft:oak_slab[type=top]"), materialFamily("minecraft:oak_planks"));
  assert.notEqual(materialFamily("minecraft:oak_planks"), materialFamily("minecraft:spruce_planks"));
});

test("a one-material box is monotone; ground, leaves and a small sample are never judged", () => {
  const box = paletteReport([...repeat("minecraft:stone_bricks", 260), ...repeat("minecraft:stone_brick_stairs[facing=north]", 40)]);
  assert.deepEqual(box.flags, ["monotone"]);
  assert.ok(box.dominantShare >= 0.99);
  const landscaped = paletteReport([...repeat("minecraft:stone_bricks", 200), ...repeat("minecraft:grass_block", 900),
    ...repeat("minecraft:oak_leaves[persistent=true]", 400), ...repeat("minecraft:water", 100)]);
  assert.equal(landscaped.blocks, 200);
  assert.deepEqual(paletteReport(repeat("minecraft:stone", 40)).flags, []);
  assert.equal(paletteReport([]).blocks, 0);
});

test("a framed, roofed and trimmed palette passes, a muddy one asks for contrast, a rainbow is busy", () => {
  const good = paletteReport([...repeat("minecraft:white_terracotta", 120), ...repeat("minecraft:dark_oak_planks", 70),
    ...repeat("minecraft:stone_bricks", 60), ...repeat("minecraft:deepslate_tile_stairs[facing=east]", 80),
    ...repeat("minecraft:glass_pane", 20)]);
  assert.deepEqual(good.flags, []);
  assert.ok(good.materials >= 4 && good.contrast >= 0.1);
  const muddy = paletteReport([...repeat("minecraft:stone", 100), ...repeat("minecraft:andesite", 90), ...repeat("minecraft:cobblestone", 80),
    ...repeat("minecraft:stone_bricks", 70)]);
  assert.deepEqual(muddy.flags, ["low-contrast"]);
  assert.match(paletteHints(muddy)[0]!, /contrast/);
  const dyes = ["white", "orange", "magenta", "light_blue", "yellow", "lime", "pink", "gray", "cyan", "purple", "blue", "brown", "green", "red", "black"];
  const rainbow = paletteReport(dyes.flatMap(dye => repeat(`minecraft:${dye}_wool`, 20)));
  assert.ok(rainbow.flags.includes("busy"));
  assert.ok(rainbow.hueFamilies >= 4);
});
