import test from "node:test";
import assert from "node:assert/strict";
import { ARCHETYPES, ARCHETYPE_IDS, generatePlan, planSignature } from "./index.js";
import { Heightfield } from "../terrain.js";
import { MasterPlanSchema, type MasterPlan } from "../plan.js";
import { reviewPlan, roadAxisShare } from "../review.js";
import { revisePlan } from "../revise.js";
import { fitPlan } from "../fit.js";
import { type V2 } from "../geo.js";
import { NO_TARGET } from "../raster.js";
import { renderPlanPng, summarizePlan } from "../planview.js";
import { dist } from "../geo.js";

type Preset = "plains" | "hills" | "valley" | "coast" | "mountain" | "river" | "forest";
const TERRAINS: Preset[] = ["plains", "hills", "coast", "valley", "river", "mountain", "forest"];
const RADIUS: Record<string, number> = { temple_complex: 250, citadel_city: 230 };
const radiusOf = (id: string) => RADIUS[id] ?? 140;
const PAD = 40;

function terrain(preset: Preset, seed: number, radius: number) {
  return Heightfield.synthetic({ seed, minX: -radius - PAD, minZ: -radius - PAD, width: radius * 2 + PAD * 2, depth: radius * 2 + PAD * 2, preset });
}
function make(id: string, preset: Preset, seed: number) {
  const radius = radiusOf(id), hf = terrain(preset, seed, radius);
  const plan = generatePlan(id, { seed, hf, center: [0, 0], radius, kit: "timber_town", name: "", concept: "" });
  return { plan, hf, radius };
}
function revised(plan: MasterPlan, hf: Heightfield) {
  let p = plan, rv = reviewPlan(p, hf);
  for (let step = 0; step < 4 && rv.score < 5.5; step++) { p = revisePlan(p, rv, hf, step); rv = reviewPlan(p, hf); }
  return { plan: p, review: rv };
}

test("the catalogue offers at least eight distinct archetypes", () => {
  assert.ok(ARCHETYPE_IDS.length >= 8);
  for (const id of ["citadel_city", "temple_complex", "organic_village", "terraced_hill_town", "harbor_town", "fortress_stronghold", "monastery_gardens", "ruined_realm"]) assert.ok(ARCHETYPES[id], id);
});

test("every archetype yields a valid, deterministic, in-radius plan on varied terrain", () => {
  for (const id of ARCHETYPE_IDS) for (const [k, preset] of TERRAINS.entries()) {
    if ((k + id.length) % 3 === 0 && preset !== "coast" && preset !== "hills") continue;
    const seed = 3 + k;
    const t0 = performance.now(), { plan, hf, radius } = make(id, preset, seed), ms = performance.now() - t0;
    const tag = `${id}/${preset}/${seed}`;
    MasterPlanSchema.parse(plan);
    assert.ok(ms < 20_000, `${tag} took ${Math.round(ms)} ms`);
    assert.ok(plan.elements.length >= 20 && plan.elements.length <= 2500, `${tag}: ${plan.elements.length} elements`);
    assert.ok(plan.concept.length > 40 && plan.chronicle.length >= 2 && plan.gates.length >= 1, `${tag}: story`);
    const names = [plan.name, ...plan.districts.map(d => d.name)];
    assert.equal(new Set(names).size, names.length, `${tag}: repeated names ${names.join("|")}`);
    for (const e of plan.elements) {
      const pts: V2[] = "poly" in e ? (e.poly as V2[]) : "path" in e ? (e.path as V2[]) : [];
      for (const p of pts) assert.ok(dist(p, plan.center) <= radius * 1.12, `${tag}: ${e.id} lies outside the radius`);
    }
    const again = generatePlan(id, { seed, hf, center: [0, 0], radius, kit: "timber_town", name: "", concept: "" });
    assert.deepEqual(again, plan, `${tag}: not deterministic`);
    assert.ok(summarizePlan(plan).length <= 1500);
  }
});

test("different seeds give different layouts", () => {
  for (const id of ARCHETYPE_IDS) {
    const sigs = new Set<string>(), plans = new Set<string>();
    for (const seed of [11, 12, 13]) {
      const { plan } = make(id, "hills", seed);
      sigs.add(planSignature(plan));
      plans.add(JSON.stringify(plan.elements.slice(0, 40)));
    }
    assert.equal(plans.size, 3, `${id}: identical layouts`);
    assert.ok(sigs.size >= 2, `${id}: signatures ${[...sigs].join(" / ")}`);
  }
});

test("avoid pushes generatePlan towards a different signature", () => {
  const { plan, hf, radius } = make("organic_village", "plains", 5);
  const next = generatePlan("organic_village", { seed: 5, hf, center: [0, 0], radius, kit: "timber_town", name: "", concept: "", avoid: [planSignature(plan)] });
  MasterPlanSchema.parse(next);
  assert.notDeepEqual(next.elements, plan.elements);
});

test("layouts are organic, and most reach 5.5 within four revision rounds", () => {
  let ok = 0, total = 0;
  const failures: string[] = [];
  for (const id of ARCHETYPE_IDS) for (const preset of TERRAINS) for (const seed of [1, 2]) {
    if ((TERRAINS.indexOf(preset) + seed + id.length) % 2) continue;
    const { plan, hf } = make(id, preset, seed);
    const share = roadAxisShare(plan);
    assert.ok(share < 0.55, `${id}/${preset}/${seed}: ${Math.round(share * 100)}% of road length on the axes`);
    const r = revised(plan, hf);
    const strict = MasterPlanSchema.parse(r.plan);
    assert.ok(strict.revision >= plan.revision);
    total++;
    if (r.review.score >= 5.5) ok++;
    else failures.push(`${id}/${preset}/${seed}=${r.review.score} ${r.review.defects.map(d => d.code + d.severity).join(",")}`);
  }
  assert.ok(ok / total >= 0.85, `${ok}/${total} reached 5.5: ${failures.join("; ")}`);
});

test("revisePlan is deterministic, bumps the revision and keeps the plan valid", () => {
  const { plan, hf } = make("fortress_stronghold", "hills", 4);
  const rv = reviewPlan(plan, hf);
  const a = revisePlan(plan, rv, hf, 1), b = revisePlan(plan, rv, hf, 1), c = revisePlan(plan, rv, hf, 2);
  assert.deepEqual(a, b);
  assert.equal(a.revision, plan.revision + 1);
  assert.ok(a.chronicle.at(-1)!.startsWith("Revision"));
  MasterPlanSchema.parse(c);
});

test("revisePlan repairs overlaps and cuts off road clusters", () => {
  const { plan, hf } = make("organic_village", "plains", 3);
  const els = plan.elements.map(e => JSON.parse(JSON.stringify(e)) as typeof e);
  const buildings = els.filter(e => e.type === "building");
  buildings.slice(0, 4).forEach((b, k) => {
    const copy = JSON.parse(JSON.stringify(b)) as typeof b;
    copy.id = `dup${k}`;
    copy.at = [b.at[0] + 1.5, b.at[1] + 1] as V2;
    copy.poly = (b.poly as V2[]).map(p => [p[0] + 1.5, p[1] + 1] as V2);
    els.push(copy);
  });
  const damaged = MasterPlanSchema.parse({ ...plan, elements: els });
  const before = reviewPlan(damaged, hf);
  assert.ok(before.defects.some(d => d.code === "overlap"), "damage was not detected");
  const fixed = revisePlan(damaged, before, hf, 0), after = reviewPlan(fixed, hf);
  assert.ok(!after.defects.some(d => d.code === "overlap" && d.severity >= 2), `overlaps remain: ${after.defects.map(d => d.code + d.severity)}`);
  assert.ok(after.score >= before.score);
  const cut = els.filter(e => !(e.type === "road" && e.kind === "street"));
  const lonely = MasterPlanSchema.parse({ ...plan, elements: cut });
  const rv = reviewPlan(lonely, hf);
  if (rv.defects.some(d => d.code === "isolated")) {
    const healed = reviewPlan(revisePlan(lonely, rv, hf, 0), hf);
    assert.ok(healed.score >= rv.score, `${rv.score} -> ${healed.score}`);
  }
});

test("fit: dry building pads, correct surfaces, gentle roads, bounded cost", () => {
  for (const [id, preset] of [["citadel_city", "hills"], ["harbor_town", "coast"], ["terraced_hill_town", "mountain"], ["temple_complex", "plains"], ["organic_village", "river"]] as const) {
    const { plan, hf } = make(id, preset, 7);
    const t0 = performance.now(), fit = fitPlan(plan, hf), ms = performance.now() - t0;
    assert.ok(ms < 3000, `${id}: fit took ${Math.round(ms)} ms for ${plan.elements.length} elements`);
    const r = fit.raster;
    let wetBuildings = 0, padless = 0, buildings = 0;
    for (const e of fit.plan.elements) {
      if (e.type !== "building") continue;
      buildings++;
      if (e.pad === undefined) { padless++; continue; }
      const c = e.at as V2;
      if (hf.isKnown(c[0], c[1]) && hf.wetAt(c[0], c[1])) wetBuildings++;
    }
    assert.ok(buildings > 10, `${id}: ${buildings} buildings`);
    assert.equal(padless, 0, `${id}: buildings without a pad`);
    assert.ok(wetBuildings <= Math.ceil(buildings * 0.03), `${id}: ${wetBuildings} wet buildings`);
    for (const e of fit.plan.elements) {
      if (e.type === "building") {
        const c = e.at as V2;
        if (r.inside(Math.floor(c[0]), Math.floor(c[1]))) assert.equal(r.surfaceAt(c[0], c[1]), "building", `${id}: ${e.id} centre is ${r.surfaceAt(c[0], c[1])}`);
      }
    }
    for (const e of fit.plan.elements) {
      if (e.type !== "road" || e.kind === "causeway") continue;
      const pts = e.path as V2[];
      let prev: number | undefined, steep = 0, n = 0, carry = 0;
      for (let s = 0; s + 1 < pts.length; s++) {
        const len = dist(pts[s]!, pts[s + 1]!);
        for (let d = carry; d < len; d += 1) {
          const t = d / len, p: V2 = [pts[s]![0] + (pts[s + 1]![0] - pts[s]![0]) * t, pts[s]![1] + (pts[s + 1]![1] - pts[s]![1]) * t];
          carry = d + 1 - len;
          if (!r.inside(Math.floor(p[0]), Math.floor(p[1]))) { prev = undefined; continue; }
          const h = r.target[r.index(p[0], p[1])]!;
          if (h === NO_TARGET) { prev = undefined; continue; }
          if (prev !== undefined) { n++; if (Math.abs(h - prev) > 1) steep++; }
          prev = h;
        }
      }
      assert.ok(n === 0 || steep / n < 0.04, `${id}: road ${e.id} has ${steep}/${n} steps steeper than 1`);
    }
    assert.ok(fit.report.earthworks >= 0 && Number.isFinite(fit.report.earthworks));
  }
});

test("a 1500-element plan fits within the time budget", () => {
  const radius = 250, hf = terrain("hills", 9, radius);
  const plan = ARCHETYPES.citadel_city!.generate({ seed: 9, hf, center: [0, 0], radius, kit: "timber_town", name: "", concept: "" });
  const t0 = performance.now();
  fitPlan(plan, hf);
  const ms = performance.now() - t0;
  assert.ok(ms < 3000 * Math.max(1, plan.elements.length / 1500), `${plan.elements.length} elements took ${Math.round(ms)} ms`);
});

test("planview renders a PNG with and without terrain", () => {
  const { plan, hf } = make("harbor_town", "coast", 2);
  for (const png of [renderPlanPng(plan, hf, { scale: 1 }), renderPlanPng(plan, undefined, { scale: 1 })]) {
    assert.deepEqual([...png.slice(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
    assert.ok(png.length > 1000);
  }
});
