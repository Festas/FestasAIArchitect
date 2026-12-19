import test from "node:test";
import assert from "node:assert/strict";
import { Heightfield } from "./terrain.js";
import { generatePlan } from "./archetypes/index.js";
import { gateKits, siteShares } from "./biome-site.js";
import { kitFit } from "./biome.js";
import { reviewPlan } from "./review.js";
import { revisePlan } from "./revise.js";

const land = (biome: string, seed = 4, r = 200) => {
  const hf = Heightfield.synthetic({ seed, minX: -r, minZ: -r, width: 2 * r, depth: 2 * r, preset: "plains" });
  for (let x = -r; x < r; x++) for (let z = -r; z < r; z++) hf.set(x, z, hf.groundAt(x, z), hf.waterAt(x, z), biome, hf.canopyAt(x, z));
  return hf;
};
const planOn = (hf: Heightfield, kit: string) => generatePlan("organic_village", { seed: 21, hf, center: [0, 0], radius: 110, kit, name: "Probe", concept: "probe" });

test("site shares follow the biomes of the surveyed columns inside the disc", () => {
  const hf = land("minecraft:plains");
  for (let x = -200; x < 0; x++) for (let z = -200; z < 200; z++) hf.set(x, z, hf.groundAt(x, z), hf.waterAt(x, z), "minecraft:desert", 0);
  const shares = siteShares(hf, [0, 0], 150, 6);
  assert.ok(Math.abs((shares.desert ?? 0) - 0.5) < 0.06 && Math.abs((shares.plains ?? 0) - 0.5) < 0.06, JSON.stringify(shares));
  assert.deepEqual(siteShares(new Heightfield(0, 0, 40, 40), [20, 20], 15), {}, "an unsurveyed area has no biome");
});

test("a sandstone plan on green land is criticised, repaired and then accepted", () => {
  const hf = land("minecraft:plains");
  const plan = planOn(hf, "sunlit_sandstone");
  const review = reviewPlan(plan, hf);
  const defect = review.defects.find(d => d.code === "style_mismatch");
  assert.ok(defect && defect.severity === 3, JSON.stringify(review.defects.map(d => d.code)));
  assert.equal(review.metrics.kit_fit, 0);
  const better = reviewPlan(planOn(hf, "timber_town"), hf);
  assert.ok(!better.defects.some(d => d.code === "style_mismatch"));
  assert.ok(better.score > review.score + 3, `${better.score} vs ${review.score}`);

  const revised = revisePlan(plan, review, hf, 1);
  assert.notEqual(revised.kit, "sunlit_sandstone");
  assert.ok(kitFit(revised.kit, siteShares(hf, [0, 0], 110)) > 0);
  assert.ok(revised.districts.every(d => kitFit(d.kit, siteShares(hf, [0, 0], 110)) > 0));
  assert.ok(!reviewPlan(revised, hf).defects.some(d => d.code === "style_mismatch"));
});

test("sandstone is welcome in the desert and the same plan is not flagged there", () => {
  const hf = land("minecraft:desert");
  const plan = planOn(hf, "sunlit_sandstone");
  const review = reviewPlan(plan, hf);
  assert.ok(!review.defects.some(d => d.code === "style_mismatch"), JSON.stringify(review.defects));
  assert.ok((review.metrics.kit_fit ?? 0) > 0.8);
  assert.equal(gateKits(plan, siteShares(hf, [0, 0], 110)), plan, "nothing to change returns the same plan");
});

test("gating restyles the main kit and every forbidden district kit but keeps allowed ones", () => {
  const hf = land("minecraft:snowy_plains");
  const plan = planOn(hf, "timber_town");
  const mixed = { ...plan, districts: plan.districts.map((d, i) => ({ ...d, kit: i === 0 ? "terracotta_mesa" : "nordic" })) };
  const shares = siteShares(hf, [0, 0], 110);
  const gated = gateKits({ ...mixed, kit: "sunlit_sandstone" }, shares);
  assert.ok(kitFit(gated.kit, shares) > 0 && gated.kit !== "sunlit_sandstone");
  assert.equal(gated.districts[0]!.kit, gated.kit);
  if (gated.districts.length > 1) assert.equal(gated.districts[1]!.kit, "nordic");
});

const buildingKits = (plan: ReturnType<typeof planOn>) => plan.elements.flatMap(e => e.type === "building" ? [e.spec.kit] : []);
const COMPANIONS: [string, string][] = [["royal_marble", "temple_complex"], ["royal_marble", "citadel_city"], ["sakura_shrine", "temple_complex"], ["sakura_shrine", "citadel_city"]];

test("companion kits that the biome forbids never reach a district or a building, whatever the generator asks for", () => {
  const hf = land("minecraft:plains", 6, 260);
  const shares = siteShares(hf, [0, 0], 200, 12);
  let seen = 0;
  for (const [kit, archetype] of COMPANIONS) {
    for (let seed = 1; seed <= 6; seed++) {
      const plan = generatePlan(archetype, { seed: seed * 17, hf, center: [0, 0], radius: 200, kit, name: "Probe", concept: "probe" });
      const used = buildingKits(plan);
      seen += used.length;
      assert.ok(plan.districts.every(d => kitFit(d.kit, shares) > 0), `${archetype}/${kit} seed ${seed}: districts ${plan.districts.map(d => d.kit).join()}`);
      assert.ok(used.every(k => kitFit(k, shares) > 0), `${archetype}/${kit} seed ${seed}: buildings in ${[...new Set(used)].join()}`);
    }
  }
  assert.ok(seen > 300, `${seen} buildings checked`);
});

test("a plan whose buildings alone carry a forbidden kit is criticised, and gating restyles those buildings after their district", () => {
  const hf = land("minecraft:plains", 6, 260);
  const shares = siteShares(hf, [0, 0], 200, 12);
  const plan = generatePlan("citadel_city", { seed: 5, hf, center: [0, 0], radius: 200, kit: "gothic_stone", name: "Probe", concept: "probe" });
  assert.ok(!reviewPlan(plan, hf).defects.some(d => d.code === "style_mismatch"), "the generated plan is clean");
  let n = 0;
  const tainted = { ...plan, elements: plan.elements.map(e => e.type === "building" && n++ % 3 === 0 ? { ...e, spec: { ...e.spec, kit: "sunlit_sandstone" } } : e) };
  assert.ok(buildingKits(tainted).includes("sunlit_sandstone"));
  const review = reviewPlan(tainted, hf);
  const defect = review.defects.find(d => d.code === "style_mismatch");
  assert.ok(defect && defect.severity === 3 && defect.detail.includes("Gebäude"), JSON.stringify(review.defects.map(d => [d.code, d.detail])));

  const gated = gateKits(tainted, shares);
  assert.ok(buildingKits(gated).every(k => kitFit(k, shares) > 0));
  const districtKit = new Map(gated.districts.map(d => [d.id, d.kit]));
  gated.elements.forEach((e, i) => {
    const before = tainted.elements[i]!;
    if (e.type !== "building" || before.type !== "building") return;
    if (before.spec.kit === "sunlit_sandstone") assert.equal(e.spec.kit, (e.district && districtKit.get(e.district)) || gated.kit, "restyled after its district");
    else assert.equal(e, before, "allowed buildings are untouched");
  });
  assert.ok(!reviewPlan(gated, hf).defects.some(d => d.code === "style_mismatch"));
  const repaired = revisePlan(tainted, review, hf, 1);
  assert.ok(buildingKits(repaired).every(k => kitFit(k, shares) > 0), "the reviser restyles them too");
});
