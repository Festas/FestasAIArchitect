import { strict as assert } from "node:assert";
import { test } from "node:test";
import { GeminiProvider } from "./gemini-provider.js";
import { BudgetGateway } from "./llm-gateway.js";
import { BotDatabase } from "./database.js";
import { plannerProvider, quotaLimited } from "./architect-provider.js";
import { ProviderQuotaError } from "./llm-http.js";

const request = { model: "model", systemPrompt: "system", userMessage: "hello", maxOutputTokens: 10, timeoutMs: 100 };
const payload = {
  candidates: [{ finishReason: "STOP", content: { parts: [{ text: "ok" }] } }],
  usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2, thoughtsTokenCount: 3, totalTokenCount: 9 }
};

test("design critics share the budget, rotate across restarts and cannot retry through a quota pause", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  const models: string[] = [];
  const provider = quotaLimited(db, { async generateText(req) {
    models.push(req.model);
    if (models.length === 3) throw new ProviderQuotaError("daily", 0);
    return { text: '{"score":8}', inputTokens: 330, outputTokens: 8 };
  } });
  const config = { geminiModel: "gemini-3.5-flash-lite", priceTableVersion: "v1",
    inputUsdPerMillion: .3, outputUsdPerMillion: 2.5, dailyBudgetMicrousd: 250000, dailyTokenBudget: 200000 };
  const interval = 1_200_000;
  const studio = () => plannerProvider(config, db, provider, interval);
  assert.deepEqual(await studio().critique("{}"), { score: 8 });
  assert.equal(await studio().critique("{}"), undefined);
  t.mock.timers.tick(interval);
  await studio().critique("{}");
  assert.deepEqual(models, ["gemini-3.1-flash-lite", "gemini-2.5-flash-lite"]);
  t.mock.timers.tick(interval);
  await assert.rejects(studio().critique("{}"), ProviderQuotaError);
  t.mock.timers.tick(interval);
  assert.equal(studio().ready(), false);
  assert.equal(await studio().critique("{}"), undefined);
  assert.equal(models.length, 3);
});

test("a failed plan switches model only in the next slot and restores primary after recovery", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  const models: string[] = [];
  const config = { geminiModel: "gemini-2.5-flash", priceTableVersion: "v1",
    inputUsdPerMillion: .3, outputUsdPerMillion: 2.5, dailyBudgetMicrousd: 250000, dailyTokenBudget: 200000 };
  const interval = 1_200_000;
  const studio = () => plannerProvider(config, db, { async generateText(req) {
    models.push(req.model);
    if (models.length === 1) throw new Error("timeout");
    return { text: "{}", inputTokens: 100, outputTokens: 2 };
  } }, interval);
  await assert.rejects(studio().call(request), /Gateway call failed/);
  await assert.rejects(studio().call(request), /interval/);
  t.mock.timers.tick(interval);
  await studio().call(request);
  t.mock.timers.tick(interval);
  await studio().call(request);
  assert.deepEqual(models, ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.5-flash-lite"]);
});

test("Gemini charges reasoning and total usage and rejects inconsistent usage", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => Response.json(payload);
    assert.deepEqual(await new GeminiProvider("key").generateText(request), { text: "ok", inputTokens: 4, outputTokens: 5 });
    for (const usage of [
      { promptTokenCount: 4, candidatesTokenCount: 2, thoughtsTokenCount: 3 },
      { promptTokenCount: 4, candidatesTokenCount: 2, thoughtsTokenCount: 3, totalTokenCount: 8 },
      { promptTokenCount: 4, candidatesTokenCount: 2, totalTokenCount: NaN }
    ]) {
      globalThis.fetch = async () => Response.json({ ...payload, usageMetadata: usage });
      await assert.rejects(new GeminiProvider("key").generateText(request));
    }
  } finally { globalThis.fetch = original; }
});

test("Gemini rejects tool calls and bounds the provider JSON", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => Response.json({ ...payload, candidates: [{ finishReason: "STOP", content: { parts: [{ functionCall: {} }] } }] });
    await assert.rejects(new GeminiProvider("key").generateText(request));
    globalThis.fetch = async () => new Response("x".repeat(1_000_001));
    await assert.rejects(new GeminiProvider("key").generateText(request));
  } finally { globalThis.fetch = original; }
});

test("Gemini rejects invalid keys, thought parts and non-final responses", async () => {
  for (const key of ["", " ", "x\nsecret", "x".repeat(4097)]) assert.throws(() => new GeminiProvider(key));
  const original = globalThis.fetch;
  try {
    for (const candidate of [
      { finishReason: "STOP", content: { parts: [{ text: "private thought", thought: true }] } },
      { finishReason: "MAX_TOKENS", content: { parts: [{ text: "incomplete" }] } }
    ]) {
      globalThis.fetch = async (_url, init) => {
        assert.equal(init?.redirect, "error");
        return Response.json({ ...payload, candidates: [candidate] });
      };
      await assert.rejects(new GeminiProvider("key").generateText(request));
    }
  } finally { globalThis.fetch = original; }
});

test("gateway requires an explicitly thinking-disabled supported Gemini model", async () => {
  const db = new BotDatabase(":memory:");
  const limits = { dailyBudgetMicrousd: 2000, dailyTokenBudget: 2000, maxInputTokens: 1100, maxInputBytes: 100, maxOutputTokens: 10, maxResponseBytes: 100, maxTimeoutMs: 100 };
  const pricing = { provider: "gemini", model: "gemini-2.5-flash-lite", version: "v1", inputMicrousdPerMillionTokens: 1_000_000, outputMicrousdPerMillionTokens: 1_000_000 };
  const geminiRequest = { ...request, model: pricing.model };
  await assert.rejects(new BudgetGateway({ ledger: db, provider: new GeminiProvider("key"), limits, pricing }).call(geminiRequest), /reasoning/i);
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { generationConfig: { thinkingConfig: { thinkingBudget: number }; responseMimeType?: string } };
      assert.equal(body.generationConfig.thinkingConfig.thinkingBudget, 0);
      assert.equal(body.generationConfig.responseMimeType, "application/json");
      return Response.json({ ...payload, usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2, totalTokenCount: 6 } });
    };
    const disabled = new GeminiProvider("key", { disableThinking: true });
    assert.deepEqual(await new BudgetGateway({ ledger: db, provider: disabled, limits, pricing })
      .call({ ...geminiRequest, responseFormat: "json" }), { text: "ok", inputTokens: 4, outputTokens: 2 });
    await assert.rejects(disabled.generateText(request), /unsupported/i);
    globalThis.fetch = async () => Response.json(payload);
    await assert.rejects(disabled.generateText(geminiRequest));
  } finally { globalThis.fetch = original; db.close(); }
});

test("planning uses the free key first and the paid designer only when the free tier fails", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  const free: string[] = [], paid: string[] = [];
  let freeFails = false;
  const provider = quotaLimited(db, { async generateText(req) {
    free.push(req.model);
    if (freeFails) throw new ProviderQuotaError("daily", 0);
    return { text: "{}", inputTokens: 10, outputTokens: 2 };
  } });
  const pool = { async generateText(req: { model: string }) {
    paid.push(req.model);
    return { text: "{}", inputTokens: 10, outputTokens: 2 };
  } };
  const config = { geminiModel: "gemini-3.5-flash-lite", priceTableVersion: "v1",
    inputUsdPerMillion: .3, outputUsdPerMillion: 2.5, dailyBudgetMicrousd: 250000, dailyTokenBudget: 200000 };
  const studio = () => plannerProvider(config, db, provider, 60_000, pool);
  await studio().call({ ...request, maxOutputTokens: 100 });
  assert.deepEqual([free.length, paid.length], [1, 0]);
  t.mock.timers.tick(60_000);
  freeFails = true;
  const response = await studio().call({ ...request, maxOutputTokens: 100 });
  assert.equal(paid.length, 1);
  assert.equal((response as { model?: string }).model, paid[0]);
});
