import assert from "node:assert/strict";
import test from "node:test";
import { fallbackDesign } from "@festas/city-planner";
import { paletteReport } from "@festas/verifier";
import { DEFECT_PENALTIES, readRubric, rubricPrompt, rubricScore, withEvidence } from "./critique.js";
import { DesignStudio, parseVerdict, type StudioBrief, type StudioDeps } from "./design-studio.js";

const repeat = (state: string, count: number) => Array.from({ length: count }, () => ({ state }));

test("the score is computed from the categories and defects, never taken from the model", () => {
  const verdict = parseVerdict(JSON.stringify({ score: 10, scores: { silhouette: 8, detail: 6, function: 7, story: 7 },
    defects: ["flat_walls", "flush_roof"], strengths: ["Dach"], improve: ["Mehr Tiefe"], note: "ok" }))!;
  // (1.5*8 + 1.5*6 + 7 + 7) / 5 = 7.0, minus 1.5 and 1.
  assert.equal(verdict.score, 4.5);
  assert.deepEqual(verdict.defects, ["flat_walls", "flush_roof"]);
  assert.equal(rubricScore({ scores: { silhouette: 10, detail: 10, function: 10, story: 10, terrain: 10 }, defects: [] }), 10);
  const worst = rubricScore({ scores: { silhouette: 1, detail: 1, function: 1 }, defects: Object.keys(DEFECT_PENALTIES) as never });
  assert.equal(worst, 1);
});

test("the same drawing graded with different moods lands in the same place", () => {
  const generous = parseVerdict('{"scores":{"silhouette":8,"detail":7,"function":7,"story":8},"defects":["monotone_palette"]}')!;
  const strict = parseVerdict('{"scores":{"silhouette":7,"detail":7,"function":7,"story":7},"defects":["monotone_palette"]}')!;
  assert.ok(Math.abs(generous.score - strict.score) <= 0.5);
});

test("anything that is not a known category or defect is ignored, and a thin rubric falls back to the plain score", () => {
  assert.equal(readRubric({ silhouette: 7, detail: 7 }, []), undefined);
  const rubric = readRubric({ silhouette: "9", detail: 30, function: -4, story: "x", mood: 10, terrain: 5 }, ["flat_walls", "<b>", 3, "unlit"])!;
  assert.deepEqual(rubric.scores, { silhouette: 9, detail: 10, function: 0, terrain: 5 });
  assert.deepEqual(rubric.defects, ["flat_walls", "unlit"]);
  assert.equal(parseVerdict('{"scores":{"silhouette":7},"score":6}')?.score, 6);
  assert.equal(parseVerdict('{"scores":{"silhouette":7}}'), undefined);
  assert.equal(parseVerdict('{"score":"7"}')?.score, 7);
  assert.match(rubricPrompt(true), /terrain/);
  assert.doesNotMatch(rubricPrompt(false), /terrain \(/);
});

test("measured palette facts outrank what the model believes it saw", () => {
  const base = parseVerdict('{"scores":{"silhouette":7,"detail":7,"function":7,"story":7},"defects":[],"improve":["Fenster"]}')!;
  assert.equal(base.score, 7);
  const grey = withEvidence(base, paletteReport([...repeat("minecraft:stone_bricks", 280), ...repeat("minecraft:stone_brick_slab[type=bottom]", 20)]));
  assert.ok(grey.defects!.includes("monotone_palette"));
  assert.equal(grey.score, 5.5);
  assert.match(grey.improve[0]!, /Fenster/);
  assert.ok(grey.improve.some(text => /monotone/.test(text)));
  assert.equal(grey.improve.filter(text => /palette|material/i.test(text)).length, 1, "one hint per problem, not two");

  const claimed = parseVerdict('{"scores":{"silhouette":7,"detail":7,"function":7,"story":7},"defects":["monotone_palette"]}')!;
  const varied = paletteReport([...repeat("minecraft:white_terracotta", 120), ...repeat("minecraft:dark_oak_planks", 70),
    ...repeat("minecraft:stone_bricks", 60), ...repeat("minecraft:deepslate_tile_stairs[facing=east]", 80)]);
  assert.equal(withEvidence(claimed, varied).score, 7, "a palette that measures well clears the claim");
  assert.equal(withEvidence(claimed).score, 5.5, "without measurements the claim stands");
});

test("a legacy single score still works and only receives hints", () => {
  const legacy = parseVerdict('{"score":6,"improve":[]}')!;
  const checked = withEvidence(legacy, paletteReport(repeat("minecraft:stone", 300)));
  assert.equal(checked.score, 6);
  assert.ok(checked.improve.length > 0);
});

const brief: StudioBrief = { key: "Gilde#0", footprint: "plot", purpose: "civic", name: "Gildehalle", brief: "Eine Gildehalle am Markt." };

test("the studio revises from the computed score and the concrete changes the defects imply", async () => {
  const meta = new Map<string, string>();
  const prompts: string[] = [];
  let looks = 0;
  const deps: StudioDeps = {
    get: key => meta.get(key), set: (key, value) => { if (value) meta.set(key, value); else meta.delete(key); }, key: "t:",
    studioReady: () => true,
    async studio(request) {
      prompts.push(request.userMessage);
      return { text: JSON.stringify(fallbackDesign(prompts.length, "plot", "civic", `Entwurf ${prompts.length}`)) };
    },
    visionReady: () => true,
    async see(request) {
      assert.match(request.systemPrompt, /defects/);
      const bad = looks++ === 0;
      return { model: "m", text: JSON.stringify({ scores: { silhouette: bad ? 6 : 9, detail: bad ? 6 : 9, function: 8, story: 8 },
        defects: bad ? ["flat_walls", "no_entrance"] : [], strengths: ["Dach"], improve: [], note: "ok" }) };
    },
    context: () => ({ brief: brief.brief, footprint: "plot", settlement: "A", identity: "x", climate: "plains", era: "EARLY_VILLAGE",
      neighbours: [], practices: [] }),
    log: () => undefined,
    render: () => Uint8Array.from([0x89, 80, 78, 71])
  };
  const studio = new DesignStudio(deps);
  assert.equal(await studio.tick(() => brief), "drafted");
  assert.equal(await studio.tick(() => brief), "judged");
  assert.equal(await studio.tick(() => brief), "revised");
  assert.match(prompts[1]!, /flat walls/i, "the revision hears what to change");
  assert.match(prompts[1]!, /entrance/i);
  assert.equal(await studio.tick(() => brief), "ready");
  assert.equal(studio.take("plot", "Gilde#0")?.score, 8.6);
});

test("a misspelled motif block is repaired by name in the next revision", async () => {
  const meta = new Map<string, string>();
  const prompts: string[] = [];
  const base = fallbackDesign(1, "plot", "civic", "Entwurf");
  const script = { ...base,
    motifs: [{ name: "brunnen", size: [2, 1, 1] as [number, number, number], blocks: [[0, 0, 0, "stone_brick"], [1, 0, 0, "stone_bricks"]] as [number, number, number, string][] }],
    features: [...(base.features ?? []), { type: "motif" as const, name: "brunnen", volume: "main", side: "s" as const, floor: 0 }] };
  const deps: StudioDeps = {
    get: key => meta.get(key), set: (key, value) => { if (value) meta.set(key, value); else meta.delete(key); }, key: "t:",
    studioReady: () => true,
    async studio(request) { prompts.push(request.userMessage); return { text: JSON.stringify(script) }; },
    visionReady: () => true,
    async see() {
      return { model: "m", text: JSON.stringify({ scores: { silhouette: 5, detail: 5, function: 5, story: 5 }, defects: [], strengths: [], improve: [], note: "ok" }) };
    },
    context: () => ({ brief: brief.brief, footprint: "plot", settlement: "A", identity: "x", climate: "plains", era: "EARLY_VILLAGE", neighbours: [], practices: [] }),
    log: () => undefined,
    render: () => Uint8Array.from([0x89, 80, 78, 71])
  };
  const studio = new DesignStudio(deps);
  assert.equal(await studio.tick(() => brief), "drafted");
  assert.equal(await studio.tick(() => brief), "judged");
  assert.equal(await studio.tick(() => brief), "revised");
  assert.match(prompts[1]!, /did you mean \\"stone_bricks\\"/);
});
