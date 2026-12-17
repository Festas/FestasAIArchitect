import assert from "node:assert/strict";
import test from "node:test";
import { fallbackGarden, GARDEN_MATERIALS, GARDEN_WATER_MATERIALS, GardenRecipeSchema, generateGarden, synthesizeGarden } from "./garden.js";
import { assertBuildable } from "./landmark-test-kit.js";

test("gardens of both styles are valid, attached, bounded and use only declared materials", () => {
  const styles = new Set<string>();
  for (const seed of [1, 5, 6, 7, 12, 33]) {
    const recipe = fallbackGarden(seed, "Park", "plains");
    styles.add(recipe.style);
    const plan = generateGarden(recipe);
    assertBuildable(plan, GARDEN_MATERIALS);
    assert.ok(plan.blocks.length > 4_000, "a grand garden, not a lawn");
    assert.ok(plan.stances.length > 0);
    assert.ok(plan.blocks.some(b => b.state.includes("_leaves[") && b.state.includes("persistent=true")));
    assert.ok(plan.blocks.every(b => !b.state.includes("_leaves[") || b.state.includes("persistent=true")));
  }
  assert.deepEqual([...styles].sort(), ["landscape", "parterre"]);
});

test("real water is opt-in and rotation swaps the footprint", () => {
  const recipe = { ...fallbackGarden(7, "Park", "plains"), pond: true, width: 41, depth: 55 };
  assert.ok(!generateGarden(recipe).blocks.some(b => b.state.startsWith("minecraft:water")));
  const wet = generateGarden(recipe, 90, { water: true });
  assertBuildable(wet, new Set([...GARDEN_MATERIALS, ...GARDEN_WATER_MATERIALS]));
  assert.ok(wet.blocks.some(b => b.state.startsWith("minecraft:water")));
  assert.equal(wet.width, 55);
  assert.equal(wet.depth, 41);
});

test("garden synthesis accepts strict JSON only", async () => {
  const valid = { ...fallbackGarden(3, "Rosengarten", "plains"), name: "Rosengarten" };
  const context = { settlement: "Tal", climate: "plains", identity: "", lessons: [], previous: [] };
  const recipe = await synthesizeGarden(context, "m", async () => ({ text: "```json\n" + JSON.stringify(valid) + "\n```" }));
  assert.equal(recipe.name, "Rosengarten");
  await assert.rejects(synthesizeGarden(context, "m", async () => ({ text: JSON.stringify({ ...valid, command: "/op" }) })));
  assert.throws(() => GardenRecipeSchema.parse({ ...valid, width: 80 }));
});
