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

test("verbose model prose and a contradictory roof are repaired, but materials stay strictly checked", async () => {
  const site = surveySite(terrain("forest", true), ["minecraft:oak_log", "minecraft:stone"]);
  const essay = "Built where the river bends — timber halls & stone footings; generous eaves shed the frequent rain! ".repeat(4);
  const draft = {
    schemaVersion: 1, name: "Riverbend Hollow — the town that grew from the timber clearing by the water", identity: essay,
    siteRationale: `Oak/stone: ${essay}`, form: { roof: "flat", roofRise: 3, overhang: 1, facadeRhythm: 3, windows: "paired" },
    eraPalettes: Object.fromEntries(SettlementEraSchema.options.map(era => [era, {
      primary: ["minecraft:oak_planks", "minecraft:oak_planks"], accent: "minecraft:cobblestone",
      road: "minecraft:cobblestone", light: "minecraft:torch"
    }]))
  };
  const charter = await inventCharter(site, "test-model", async request => {
    assert.match(request.systemPrompt, /at most 160 characters/);
    return { text: JSON.stringify(draft) };
  }, true);
  assert.ok(charter.name.length <= 60 && charter.identity.length <= 160 && charter.siteRationale.length <= 160);
  assert.match(charter.identity, /^Built where the river bends - timber halls - stone footings/);
  assert.equal(charter.form.roofRise, 0);
  assert.deepEqual(charter.eraPalettes.PIONEER_CAMP.primary, ["minecraft:oak_planks"]);
  assert.deepEqual(charter.eraPalettes.PIONEER_CAMP.accent, ["minecraft:cobblestone"]);
  draft.eraPalettes.MATURE_CITY!.road = "minecraft:diamond_block";
  await assert.rejects(inventCharter(site, "test-model", async () => ({ text: JSON.stringify(draft) }), true), /unobserved/);
});

test("a connected and stocked settlement advances once; catalogue avoids repetition and failed designs", () => {
  const milestones = { completedBuildings: 3, connectedBuildings: 2, stockedMaterials: 64,
    hasDepot: true, hasWorkshop: false, hasCivicBuilding: false };
  assert.equal(nextSettlementEra("PIONEER_CAMP", milestones), "EARLY_VILLAGE");
  const empty = { ...milestones, stockedMaterials: 0 };
  assert.equal(nextSettlementEra("PIONEER_CAMP", empty), "PIONEER_CAMP");
  assert.equal(nextSettlementEra("PIONEER_CAMP", empty, true), "EARLY_VILLAGE");
  assert.equal(nextSettlementEra("PIONEER_CAMP", { ...empty, connectedBuildings: 1 }, true), "PIONEER_CAMP");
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
