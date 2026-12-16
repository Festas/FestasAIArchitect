import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { BudgetGateway } from "./llm-gateway.js";
import {
  STYLE_BRIEF_GROUNDING,
  STYLE_BRIEF_CATEGORIES,
  STYLE_BRIEF_DETAILS,
  STYLE_BRIEF_NAMES,
  STYLE_BRIEF_PALETTES,
  STYLE_BRIEF_PROPORTIONS,
  STYLE_BRIEF_ROOF_SHAPES,
  generateStyleBrief,
  type StyleBrief,
  type StyleBriefCategory
} from "./style-brief.js";

const brief: StyleBrief = {
  schemaVersion: 1,
  name: "market-hall",
  palette: "warm-stone",
  proportions: "wide",
  roofShape: "gable",
  details: ["timber-framing", "arched-entrance"]
};

function fakeGateway(text: string, onCall?: (request: unknown) => void): BudgetGateway {
  return {
    async call(request: unknown) {
      onCall?.(request);
      return { text, inputTokens: 10, outputTokens: 10 };
    }
  } as unknown as BudgetGateway;
}

test("style briefs use the existing budget gateway and return only bounded style enums", async () => {
  let request: unknown;
  const result = await generateStyleBrief(
    fakeGateway(JSON.stringify(brief), (received) => { request = received; }),
    "market"
  );

  assert.deepEqual(result, brief);
  assert.deepEqual(Object.keys(result).sort(), ["details", "name", "palette", "proportions", "roofShape", "schemaVersion"]);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.details), true);

  const gatewayRequest = request as { model: string; systemPrompt: string; userMessage: string; maxOutputTokens: number; timeoutMs: number };
  assert.equal(gatewayRequest.model, "style-model");
  assert.match(gatewayRequest.systemPrompt, /unverbindlicher Stilvorschlag/i);
  assert.match(gatewayRequest.systemPrompt, /keine Koordinaten/i);
  assert.match(gatewayRequest.userMessage, /market/);
  assert.equal(gatewayRequest.maxOutputTokens, 128);
  assert.equal(gatewayRequest.timeoutMs, 5_000);
});

test("style-brief configuration and categories are explicit finite lists", () => {
  assert.deepEqual(STYLE_BRIEF_CATEGORIES, ["civic", "garden", "market", "residential", "workshop"]);
  assert.ok(STYLE_BRIEF_NAMES.includes(brief.name));
  assert.ok(STYLE_BRIEF_PALETTES.includes(brief.palette));
  assert.ok(STYLE_BRIEF_PROPORTIONS.includes(brief.proportions));
  assert.ok(STYLE_BRIEF_ROOF_SHAPES.includes(brief.roofShape));
  assert.ok(brief.details.every((detail) => STYLE_BRIEF_DETAILS.includes(detail)));
});

test("invalid category is rejected before the gateway is called", async () => {
  let calls = 0;
  await assert.rejects(
    generateStyleBrief(fakeGateway(JSON.stringify(brief), () => { calls++; }), "arbitrary prompt" as StyleBriefCategory),
    /Invalid style-brief category/
  );
  assert.equal(calls, 0);
});

test("model output must be strict JSON with exactly the allowed fields and enum values", async () => {
  const invalid = [
    "```json\n" + JSON.stringify(brief) + "\n```",
    JSON.stringify({ ...brief, x: 1 }),
    JSON.stringify({ ...brief, coordinates: { x: 1, y: 2, z: 3 } }),
    JSON.stringify({ ...brief, name: "A nice house at 100 64 -200" }),
    JSON.stringify({ ...brief, palette: "diamond-blocks" }),
    JSON.stringify({ ...brief, details: ["timber-framing", "timber-framing"] }),
    JSON.stringify({ ...brief, details: ["timber-framing", "redstone-circuit"] }),
    JSON.stringify({ ...brief, details: ["timber-framing", "arched-entrance", "courtyard", "chimney", "dormer"] }),
    JSON.stringify({ ...brief, schemaVersion: 2 })
  ];

  for (const text of invalid) {
    await assert.rejects(generateStyleBrief(fakeGateway(text), "market"), /Invalid style-brief response/);
  }
});

test("web research and grounding are explicitly unavailable and never requested", async () => {
  assert.deepEqual(STYLE_BRIEF_GROUNDING, {
    available: false,
    reason: "The text-only BudgetGateway has no verified web retrieval or source-validation capability."
  });

  let request: unknown;
  await generateStyleBrief(fakeGateway(JSON.stringify(brief), (received) => { request = received; }), "garden");
  const serializedRequest = JSON.stringify(request).toLowerCase();
  assert.equal(serializedRequest.includes("search the web"), false);
  assert.equal(serializedRequest.includes("grounding"), false);
});
