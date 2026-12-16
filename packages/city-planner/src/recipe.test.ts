import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { ArchitecturalCharterSchema, SettlementEraSchema } from "@festas/shared";
import { checkRecipe, visionScore } from "@festas/verifier";
import { readRecipe, saveRecipe, synthesizeRecipe, type BuildingRecipe, type RecipeContext } from "./recipe.js";
import { importSchematic } from "./schematic.js";

const wall = "minecraft:oak_planks", accent = "minecraft:cobblestone";
const context: RecipeContext = {
  era: "PIONEER_CAMP", district: "river", purpose: "starter_depot", palette: [wall, accent], avoid: [],
  charter: ArchitecturalCharterSchema.parse({
    schemaVersion: 1, name: "River", identity: "Raised roofs", siteRationale: "Rain",
    form: { roof: "gable", roofRise: 3, overhang: 1, facadeRhythm: 3, windows: "paired" },
    eraPalettes: Object.fromEntries(SettlementEraSchema.options.map(era => [era, {
      primary: [wall], accent: [accent], road: accent, light: "minecraft:torch"
    }]))
  })
};
const recipe: BuildingRecipe = {
  schemaVersion: 1, width: 9, depth: 9, wallHeight: 3, footprint: "hall", ridge: "north-south",
  wall, floor: accent, accent, roof: wall
};

test("synthesis is purpose-specific, coordinate-free and strictly limited to local cubes", async () => {
  assert.deepEqual(await synthesizeRecipe(context, "model", async request => {
    assert.match(request.userMessage, /starter_depot/);
    assert.match(request.userMessage, /Raised roofs/);
    return { text: JSON.stringify(recipe) };
  }), recipe);
  for (const change of [{ x: 5 }, { width: 12 }, { roof: "minecraft:stone" }, { wall: "minecraft:chest" }]) {
    await assert.rejects(synthesizeRecipe(context, "model", async () => ({ text: JSON.stringify({ ...recipe, ...change }) })));
  }
});

test("Sponge v2 round-trips and catalogue reads reject tampering and links", async t => {
  const dir = mkdtempSync("./recipe-test-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const plan = saveRecipe(dir, context, recipe);
  assert.deepEqual(readRecipe(dir, plan.id), plan);
  assert.deepEqual(saveRecipe(dir, context, recipe), plan);
  const path = join(dir, `${plan.id}.schem`);
  const { model } = await importSchematic(readFileSync(path), "generated");
  assert.equal(model.voxels.filter(v => v.state !== "minecraft:air").length, plan.blocks.length);
  assert.equal(Object.values(plan.billOfMaterials).reduce((n, count) => n + count), plan.blocks.length);
  assert.ok(!plan.blocks.some(({ position: [x, y, z] }) => x === 4 && z <= 4 && (y === 1 || y === 2)));
  assert.throws(() => saveRecipe(dir, { ...context, avoid: [plan.variant] }, recipe));
  assert.throws(() => readRecipe(dir, "../escape"));
  const metadata = join(dir, `${plan.id}.json`);
  const original = readFileSync(metadata, "utf8");
  writeFileSync(metadata, original.replace("starter_depot", "residence"));
  assert.throws(() => readRecipe(dir, plan.id), /integrity/);
  writeFileSync(metadata, original);
  writeFileSync(path, "corrupt");
  assert.throws(() => readRecipe(dir, plan.id));
  unlinkSync(path);
  symlinkSync("missing", path);
  assert.throws(() => readRecipe(dir, plan.id));
});

test("verification rejects blocked entrances and unsupported details, and spots unexpected infill", t => {
  const dir = mkdtempSync("./recipe-test-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { blocks } = saveRecipe(dir, context, recipe);
  const byPoint = new Map(blocks.map(b => [b.position.join(), b.state]));
  assert.equal(visionScore(blocks, p => byPoint.get(p.join())), 1);
  byPoint.set("4,1,1", wall);
  assert.ok(visionScore(blocks, p => byPoint.get(p.join())) < 1);
  assert.throws(() => checkRecipe([...blocks, { position: [4, 1, 1], state: wall }], 9, 9, 3, 3), /entrance/);
  assert.throws(() => checkRecipe([...blocks, { position: [3, 2, 4], state: wall }], 9, 9, 3, 3), /Unsupported/);
  assert.throws(() => checkRecipe(blocks.filter(b => b.position.join() !== "4,3,1"), 9, 9, 3, 3), /doorway/);
});

test("charter roof families change geometry independently of model output", t => {
  const dir = mkdtempSync("./recipe-test-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const shapes = new Set<string>();
  for (const roof of ["flat", "hip", "gable", "shed"] as const) {
    const form = { ...context.charter.form, roof, roofRise: roof === "flat" ? 0 : 3 };
    const plan = saveRecipe(dir, { ...context, charter: { ...context.charter, form } }, recipe);
    shapes.add(JSON.stringify(plan.blocks.map(b => b.position)));
  }
  assert.equal(shapes.size, 4);
});
