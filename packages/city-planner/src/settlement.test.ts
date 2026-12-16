import assert from "node:assert/strict";
import test from "node:test";
import { SettlementEraSchema, type TerrainSnapshot } from "@festas/shared";
import { chooseCatalogueEntry, inventCharter, nextSettlementEra, surveySite } from "./settlement.js";
import { planCrafting } from "./crafting.js";

function terrain(biome: string, wet: boolean): Pick<TerrainSnapshot, "columns"> {
  return { columns: [62, 70, 76].map((surfaceY, x) => ({
    x, z: 0, biome: `minecraft:${biome}`, surfaceY, waterY: wet && x === 0 ? 63 : null,
    slope: 8, claim: x === 2 ? "protected" : "allowed"
  })) };
}

test("founding sends only site aggregates and rejects a charter copied from a different biome", async () => {
  const taiga = surveySite(terrain("taiga", true), ["minecraft:spruce_log", "minecraft:stone"]);
  const savanna = surveySite(terrain("savanna", false), ["minecraft:acacia_log", "minecraft:granite"]);
  assert.equal(taiga.waterPercent, 50);
  assert.equal(savanna.waterPercent, 0);
  assert.equal(taiga.elevation.max, 70);
  const manifest = (wood: string, stone: string, roof: "gable" | "flat", name: string) => ({
    schemaVersion: 1, name, identity: `${name} architecture`, siteRationale: `Local ${wood} and ${stone}`,
    form: { roof, roofRise: roof === "flat" ? 0 : 4, overhang: 1, facadeRhythm: 3, windows: "paired" },
    eraPalettes: Object.fromEntries(SettlementEraSchema.options.map(era => [era, {
      primary: [`minecraft:${wood}_planks`], accent: [`minecraft:${stone}`], road: `minecraft:${stone}`, light: "minecraft:torch"
    }]))
  });
  const alpine = manifest("spruce", "stone", "gable", "River Pines");
  const dry = manifest("acacia", "granite", "flat", "Red Cliff");
  const a = await inventCharter(taiga, "test-model", async request => {
    assert.match(request.userMessage, /minecraft:taiga/);
    assert.doesNotMatch(request.userMessage, /"surfaceY"|"claim"|"x":/);
    return { text: JSON.stringify(alpine) };
  });
  const b = await inventCharter(savanna, "test-model", async () => ({ text: JSON.stringify(dry) }));
  assert.notDeepEqual(a.eraPalettes, b.eraPalettes);
  assert.notEqual(a.form.roof, b.form.roof);
  await assert.rejects(inventCharter(savanna, "test-model", async () => ({ text: JSON.stringify(alpine) })), /unobserved/);
  dry.eraPalettes.PIONEER_CAMP!.road = "minecraft:not_a_block";
  await assert.rejects(inventCharter(savanna, "test-model", async () => ({ text: JSON.stringify(dry) })));
});

test("a connected and stocked settlement advances once; catalogue avoids repetition and failed designs", () => {
  const milestones = { completedBuildings: 3, connectedBuildings: 2, stockedMaterials: 64,
    hasDepot: true, hasWorkshop: false, hasCivicBuilding: false };
  assert.equal(nextSettlementEra("PIONEER_CAMP", milestones), "EARLY_VILLAGE");
  assert.equal(nextSettlementEra("PIONEER_CAMP", { ...milestones, connectedBuildings: 1 }), "PIONEER_CAMP");
  const target = { era: "EARLY_VILLAGE", districtId: "river", purpose: "residence" } as const;
  const candidate = { ...target, id: "river-house", successfulBuilds: 2, failedBuilds: 0,
    visionScore: 0.9, positiveFeedback: 1, nearestUseDistance: 60, deprecated: false };
  assert.deepEqual(chooseCatalogueEntry([candidate], target), { kind: "reuse", id: candidate.id });
  assert.deepEqual(chooseCatalogueEntry([{ ...candidate, nearestUseDistance: 20 }, { ...candidate, failedBuilds: 2 }], target),
    { kind: "synthesize" });
});

test("Java crafting consumes real recipe ingredients and respects batch yields and shortages", () => {
  assert.deepEqual(planCrafting("spruce_door", 3, { spruce_log: 2 })?.map(step => [step.item, step.count, step.table]),
    [["spruce_planks", 8, false], ["spruce_door", 3, true]]);
  assert.deepEqual(planCrafting("chest", 1, { spruce_log: 2 })?.at(-1)?.ingredients, { spruce_planks: 8 });
  assert.deepEqual(planCrafting("stone_brick_stairs", 4, { stone: 8 })?.map(step => [step.item, step.count]),
    [["stone_bricks", 8], ["stone_brick_stairs", 4]]);
  assert.equal(planCrafting("spruce_door", 3, { spruce_log: 1 }), undefined);
});
