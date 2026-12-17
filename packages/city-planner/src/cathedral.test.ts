import assert from "node:assert/strict";
import test from "node:test";
import { CATHEDRAL_MATERIALS, CATHEDRAL_STAINED_MATERIALS, CathedralRecipeSchema, fallbackCathedral, generateCathedral,
  synthesizeCathedral, type CathedralRecipe } from "./cathedral.js";
import { assertBuildable } from "./landmark-test-kit.js";

const base = (over: Partial<CathedralRecipe> = {}): CathedralRecipe => ({ ...fallbackCathedral(1, "Dom", "plains"), ...over });

test("cathedrals of every style and tower layout are valid, attached, bounded and allowlisted", () => {
  const cases: Partial<CathedralRecipe>[] = [
    { style: "gothic", towers: "twin", transept: true, aisleWidth: 5, naveWidth: 13, length: 41, towerHeight: 60, spire: true },
    { style: "gothic", towers: "front", transept: false, aisleWidth: 0, naveWidth: 7, buttresses: true },
    { style: "romanesque", towers: "crossing", transept: true, aisleWidth: 3, spire: false, palette: "sandstone" },
    { style: "timber-hall", towers: "front", transept: false, aisleWidth: 4, purpose: "great-hall", roof: "spruce", forecourt: "garden" },
    { style: "gothic", towers: "crossing", transept: false, aisleWidth: 4, purpose: "town-hall", palette: "white" }
  ];
  for (const [i, over] of cases.entries()) for (const rotation of [0, 270] as const) {
    const plan = generateCathedral(base({ ...over, seed: 100 + i }), rotation);
    assertBuildable(plan, CATHEDRAL_MATERIALS);
    assert.ok(plan.blocks.length > 5_000, "a landmark is far larger than a house");
    assert.ok(plan.elevations.tower > plan.elevations.ridge && plan.elevations.ridge > plan.elevations.nave);
    assert.ok(plan.stances.length > 0);
  }
  for (const seed of [2, 9, 15, 28, 41]) assertBuildable(generateCathedral(fallbackCathedral(seed, "Dom", "taiga")), CATHEDRAL_MATERIALS);
});

test("gothic naves get flying buttresses, a rose window, twin doors and a spire finial", () => {
  const plan = generateCathedral(base({ style: "gothic", aisleWidth: 4, buttresses: true, towers: "twin", spire: true }));
  const names = plan.blocks.map(b => b.state);
  assert.ok(names.some(s => /_door\[.*hinge=left/.test(s)) && names.some(s => /_door\[.*hinge=right/.test(s)));
  assert.ok(names.filter(s => s.includes("glass_pane")).length > 150);
  assert.ok(names.some(s => /_stairs\[.*shape=(inner|outer)_/.test(s)));
  assert.ok(plan.height >= 50);
});

test("stained glass is opt-in", () => {
  const recipe = base({ style: "gothic", aisleWidth: 3 });
  const isStained = (s: string) => [...CATHEDRAL_STAINED_MATERIALS].some(n => s.startsWith(`minecraft:${n}`));
  assert.ok(!generateCathedral(recipe).blocks.some(b => isStained(b.state)));
  const stained = generateCathedral(recipe, 90, { stainedGlass: true });
  assertBuildable(stained, new Set([...CATHEDRAL_MATERIALS, ...CATHEDRAL_STAINED_MATERIALS]));
  assert.ok(stained.blocks.some(b => isStained(b.state)));
});

test("cathedral synthesis accepts strict JSON only", async () => {
  const valid = base({ name: "Sankt Festas" });
  const context = { settlement: "Tal", climate: "plains", identity: "", lessons: [], previous: [] };
  const recipe = await synthesizeCathedral(context, "m", async () => ({ text: "```json\n" + JSON.stringify(valid) + "\n```" }));
  assert.equal(recipe.name, "Sankt Festas");
  await assert.rejects(synthesizeCathedral(context, "m", async () => ({ text: JSON.stringify({ ...valid, command: "/op" }) })));
  assert.throws(() => CathedralRecipeSchema.parse({ ...valid, towerHeight: 90 }));
});
