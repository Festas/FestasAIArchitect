import assert from "node:assert/strict";
import test from "node:test";
import { fallbackDesign } from "@festas/city-planner";
import { DesignStudio, parseVerdict, STUDIO_MAX_FAILURES, STUDIO_MAX_ITERATIONS, type StudioBrief, type StudioDeps } from "./design-studio.js";

const brief: StudioBrief = { key: "Gilde#0", footprint: "plot", purpose: "civic", name: "Gildehalle", brief: "Eine Gildehalle am Markt." };

function harness(scores: number[], options: { studioReady?: () => boolean; visionReady?: () => boolean; failDrafts?: number;
  milestone?: StudioDeps["milestone"] } = {}) {
  const meta = new Map<string, string>();
  const calls: string[] = [];
  const logs: string[] = [];
  let seen = 0;
  const deps: StudioDeps = {
    get: key => meta.get(key), set: (key, value) => { if (value) meta.set(key, value); else meta.delete(key); }, key: "t:",
    studioReady: options.studioReady ?? (() => true),
    async studio(request) {
      calls.push(/previous|revise/i.test(request.systemPrompt) ? "revise" : "draft");
      if (calls.length <= (options.failDrafts ?? 0)) throw new Error("x", { cause: "timeout" });
      return { text: JSON.stringify(fallbackDesign(calls.length, "plot", "civic", `Entwurf ${calls.length}`)) };
    },
    visionReady: options.visionReady ?? (() => true),
    milestone: options.milestone,
    async see(request) {
      assert.equal(request.images.length, 1);
      assert.deepEqual([...request.images[0].data.slice(1, 4)], [80, 78, 71], "a PNG is shown to the critic");
      const score = scores[seen++] ?? 5;
      return { model: "m", text: JSON.stringify({ score, strengths: ["Dach"], improve: ["Mehr Tiefe"], note: "ok" }) };
    },
    context: () => ({ brief: brief.brief, footprint: "plot", settlement: "A", identity: "x", climate: "plains", era: "EARLY_VILLAGE",
      neighbours: [], practices: [] }),
    log: message => { logs.push(message); }
  };
  return { studio: new DesignStudio(deps), calls, meta, logs };
}

test("the studio drafts, looks at its rendering, revises until convinced and hands the best design over once", async () => {
  const { studio, calls } = harness([5, 9]);
  assert.equal(await studio.tick(() => brief), "drafted");
  assert.equal(studio.statusFor("Gilde#0"), "working");
  assert.equal(await studio.tick(() => brief), "judged");
  assert.equal(await studio.tick(() => brief), "revised");
  assert.equal(await studio.tick(() => brief), "ready");
  assert.deepEqual(calls, ["draft", "revise"]);
  assert.equal(studio.take("grand"), undefined, "footprint must match");
  const taken = studio.take("plot", "Gilde#0");
  assert.equal(taken?.score, 9);
  assert.equal(studio.take("plot"), undefined, "a design is handed over only once");
});

test("weak designs stop after the iteration budget and are discarded instead of built", async () => {
  const { studio } = harness([2, 3, 2, 3]);
  let outcome = "";
  for (let n = 0; n < 2 * STUDIO_MAX_ITERATIONS && outcome !== "ready"; n++) outcome = await studio.tick(() => brief);
  assert.equal(outcome, "ready");
  assert.equal(studio.take("plot"), undefined);
});

test("without model slots the studio rests and never blocks", async () => {
  const { studio } = harness([9], { studioReady: () => false });
  assert.equal(await studio.tick(() => brief), "resting");
  assert.equal(await studio.tick(() => undefined), "resting");
});

test("built designs are judged from real blocks and teach later drafts with their motifs", async () => {
  const { studio } = harness([8]);
  const script = fallbackDesign(4, "plot", "civic", "Halle");
  const entry = await studio.reviewBuilt({ name: "Halle", brief, script, designScore: 8, variant: "v",
    blocks: [{ position: [0, 0, 0], state: "minecraft:stone" }, { position: [0, 1, 0], state: "minecraft:oak_planks" }], completion: 100 });
  assert.equal(entry?.builtScore, 8);
  assert.equal(studio.library().length, 1);
  assert.match(studio.lessons()[0], /Halle/);
});

test("grand audit never rounds a smaller disagreement up into paid eligibility", async () => {
  let calls = 0;
  const { studio } = harness([5.4, 5, 5], { async milestone() { calls++; return undefined; } });
  const built = { name:"Halle", brief:{ ...brief,footprint:"grand" as const },script:fallbackDesign(4,"grand","civic","Halle"),
    designScore:8,variant:"v",blocks:[{ position:[0,0,0] as [number,number,number],state:"minecraft:stone" }],completion:95 };
  assert.equal((await studio.reviewBuilt(built))?.builtScore,5.4);
  await studio.reviewBuilt({ ...built,completion:94.9 });
  assert.equal(calls,0);
  await studio.reviewBuilt(built);
  assert.equal(calls,1);
});

test("critic verdicts are bounded and sanitised", () => {
  assert.equal(parseVerdict("kein json"), undefined);
  const v = parseVerdict('{"score":"7","strengths":["<b>gut</b>"],"improve":["/op x mehr Tiefe"],"note":"https://x schön"}');
  assert.equal(v?.score, 7);
  assert.ok(!/[<>]/.test(v!.strengths[0]));
});

test("provider failures do not use up iterations; a commission without any draft is abandoned", async () => {
  const flaky = harness([9], { failDrafts: 2 });
  assert.equal(await flaky.studio.tick(() => brief), "draft-failed");
  assert.equal(await flaky.studio.tick(() => brief), "draft-failed");
  assert.equal(await flaky.studio.tick(() => brief), "drafted");
  assert.equal(await flaky.studio.tick(() => brief), "ready");
  assert.equal(flaky.studio.take("plot")?.score, 9);
  assert.ok(flaky.logs.includes("Architect studio draft-failed-timeout"));
  const dead = harness([], { failDrafts: 99 });
  let outcome = "";
  for (let n = 0; n < STUDIO_MAX_FAILURES; n++) outcome = await dead.studio.tick(() => brief);
  assert.equal(outcome, "abandoned");
  assert.equal(dead.studio.state(), undefined);
});
