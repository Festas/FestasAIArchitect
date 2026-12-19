import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { LLMProvider } from "@festas/shared";
import { GeminiQuotaRouter, QuotaDeferredError } from "@festas/world-brain";
import { GeminiProvider } from "./gemini-provider.js";
import { BudgetGateway } from "./llm-gateway.js";
import { BotDatabase } from "./database.js";
import { plannerProvider, quotaLimited } from "./architect-provider.js";
import { ProviderQuotaError } from "./llm-http.js";

const request = { model: "model", systemPrompt: "system", userMessage: "hello", maxOutputTokens: 10, timeoutMs: 100 };
function route(db: BotDatabase, freeProvider: LLMProvider, paidProvider: LLMProvider, paidRequests = 2) {
  return new GeminiQuotaRouter({
    freeProvider, paidProvider, freeModel: "gemini-3.5-flash-lite", freeAlternates: ["gemini-3.1-flash-lite"],
    paidModel: "gemini-3.1-pro-preview", freeLimits: { rpm: 10, tpm: 250_000, rpd: 1_000 },
    paidLimits: { maxRequestsPerUtcDay: paidRequests, maxTokensPerUtcDay: 48_000 },
    previousPaidUsage:day => db.previousGeminiUsage(day),
    store: { get: key => db.getArchitectMeta(key), set: (key, value) => db.setArchitectMeta(key, value) }
  });
}
test("upgrading imports same-day billed and uncertain reservations once, without counting free or deferred work",async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  t.mock.timers.enable({apis:["Date"],now:Date.UTC(2026,1,2,12)});
  const limits = { dailyTokenBudget:100_000,dailyBudgetMicrousd:100_000 };
  const reserve = (price:number, day?:Date) => db.reserveUsage("gemini","flash","v1",price,10_000,limits,day)!.id;
  db.markUsageUnknown(reserve(1));
  db.settleUsage(reserve(1),1,13);
  db.settleUsage(reserve(1),0,0);
  reserve(0);
  reserve(1,new Date(Date.UTC(2026,1,1)));
  const free = { async generateText() { return { text:"ok",inputTokens:2,outputTokens:3 }; } };
  const make = () => route(db,free,{ ...free });
  const reason = { kind:"novel-tool-synthesis",failedFreeTrials:2,existingSkill:false } as const;
  const paid = { ...request,model:"gemini-3.1-pro-preview",responseFormat:"json" as const };
  const router = make();
  assert.deepEqual(JSON.parse(db.getArchitectMeta("gemini-router-v1")!).paid.carried,{ requests:2,tokens:20_000 });
  await assert.rejects(router.escalate(reason,paid),QuotaDeferredError);
  await assert.rejects(make().escalate(reason,paid),QuotaDeferredError);
  assert.equal((await make().generateText(request)).text,"ok");
  t.mock.timers.tick(86_400_000);
  assert.equal((await make().escalate(reason,paid)).text,"ok");
});
const payload = {
  candidates: [{ finishReason: "STOP", content: { parts: [{ text: "ok" }] } }],
  usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2, thoughtsTokenCount: 3, totalTokenCount: 9 }
};

test("design critics share the budget, rotate across restarts and cannot retry through a quota pause", async t => {
  // Midday UTC is early morning in Pacific time: the daily quota refill is hours away whenever this runs.
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 1, 2, 12) });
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

test("routine planning never spills over to the paid designer when the free tier fails", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 1, 2, 12) });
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
  const router = route(db, provider, pool);
  const studio = () => plannerProvider(config, db, router, 60_000, router);
  await studio().call({ ...request, maxOutputTokens: 100 });
  assert.deepEqual([free.length, paid.length], [1, 0]);
  t.mock.timers.tick(60_000);
  freeFails = true;
  await assert.rejects(studio().call({ ...request, maxOutputTokens: 100 }), ProviderQuotaError);
  assert.equal(paid.length, 0);
});

test("Gemini offers Google Search only when grounding is requested and still rejects function calls", async () => {
  const original = globalThis.fetch;
  const bodies: Record<string, unknown>[] = [];
  const grounded = { ...payload, usageMetadata: { promptTokenCount: 4, toolUsePromptTokenCount: 50, candidatesTokenCount: 2, totalTokenCount: 56 } };
  try {
    globalThis.fetch = async (_url, init) => { bodies.push(JSON.parse(String(init?.body))); return Response.json(payload); };
    await new GeminiProvider("key").generateText({ ...request, responseFormat: "json" });
    assert.equal(bodies[0].tools, undefined);
    globalThis.fetch = async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({ ...grounded, candidates: [{ ...grounded.candidates[0], groundingMetadata: {
        webSearchQueries: ["castle"], groundingChunks: [
          { web: { uri: "https://vertexaisearch.example/redirect", title: "minecraft.wiki <b>Castles</b>" } },
          ...Array.from({ length: 8 }, (_, i) => ({ web: { title: `Guide ${i}` } }))
        ] } }] });
    };
    const response = await new GeminiProvider("key").generateText({ ...request, responseFormat: "json", grounding: true });
    assert.deepEqual(bodies[1].tools, [{ google_search: {} }]);
    assert.equal((bodies[1].generationConfig as { responseMimeType?: string }).responseMimeType, undefined);
    assert.deepEqual(response, { text: "ok", inputTokens: 54, outputTokens: 2,
      sources: ["minecraft.wiki bCastlesb", "Guide 0", "Guide 1", "Guide 2", "Guide 3"] });
    for (const part of [{ functionCall: { name: "x" } }, { text: "x", functionCall: {} }, { text: "x", inlineData: {} }, { functionResponse: {} }]) {
      globalThis.fetch = async () => Response.json({ ...grounded, candidates: [{ finishReason: "STOP", content: { parts: [part] } }] });
      await assert.rejects(new GeminiProvider("key").generateText({ ...request, grounding: true }));
    }
    globalThis.fetch = async () => Response.json(grounded);
    await assert.rejects(new GeminiProvider("key").generateText(request), /Invalid Gemini response/);
    await assert.rejects(new GeminiProvider("key").generateText({ ...request, grounding: "yes" as unknown as boolean }));
  } finally { globalThis.fetch = original; }
});

test("planner research uses only the free key, grounded, on its own interval and never during a 429 pause", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  const free: { model: string; grounding?: boolean }[] = [], paid: string[] = [];
  let quota = false;
  const provider = quotaLimited(db, { async generateText(req) {
    free.push({ model: req.model, grounding: req.grounding });
    if (quota) throw new ProviderQuotaError("short", 3_600_000);
    return { text: "{}", inputTokens: 900, outputTokens: 20, sources: ["Guide"] };
  } });
  const pool = { async generateText(req: { model: string }) { paid.push(req.model); return { text: "{}", inputTokens: 1, outputTokens: 1 }; } };
  const config = { geminiModel: "gemini-3.5-flash-lite", priceTableVersion: "v1",
    inputUsdPerMillion: .3, outputUsdPerMillion: 2.5, dailyBudgetMicrousd: 250000, dailyTokenBudget: 200000 };
  const router = route(db, provider, pool);
  const studio = (options?: { research?: boolean }) => plannerProvider(config, db, router, 60_000, router, options);
  const research = { systemPrompt: "s", userMessage: "u", maxOutputTokens: 4_000, timeoutMs: 90_000 };
  assert.equal(studio({ research: false }).researchReady(), false);
  assert.equal(await studio({ research: false }).research(research), undefined);
  assert.equal(studio().researchReady(), true);
  assert.deepEqual(await studio().research(research), { text: "{}", inputTokens: 900, outputTokens: 20, sources: ["Guide"] });
  assert.equal(studio().researchReady(), false);
  assert.equal(await studio().research(research), undefined);
  assert.equal(studio().ready(), true);
  t.mock.timers.tick(45 * 60_000);
  quota = true;
  await assert.rejects(studio().research(research), ProviderQuotaError);
  assert.equal(studio().ready(), true, "a grounding quota does not pause the other free-key calls");
  t.mock.timers.tick(45 * 60_000);
  assert.equal(studio().researchReady(), false);
  assert.equal(await studio().research(research), undefined);
  assert.deepEqual(free, [{ model: "gemini-3.1-flash-lite", grounding: true }, { model: "gemini-3.1-flash-lite", grounding: true }]);
  assert.deepEqual(paid, []);
});

const png = (size = 64) => {
  const data = new Uint8Array(size);
  data.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return { mimeType: "image/png" as const, data };
};

test("Gemini sends PNG images as inline parts after the text and validates image limits", async () => {
  const original = globalThis.fetch;
  const bodies: { contents: { parts: Record<string, unknown>[] }[] }[] = [];
  try {
    globalThis.fetch = async (_url, init) => { bodies.push(JSON.parse(String(init?.body))); return Response.json(payload); };
    await new GeminiProvider("key").generateText(request);
    assert.deepEqual(bodies[0].contents[0].parts, [{ text: "hello" }]);
    await new GeminiProvider("key").generateText({ ...request, images: [png(10), png(12)] });
    const parts = bodies[1].contents[0].parts;
    assert.deepEqual(parts[0], { text: "hello" });
    assert.deepEqual(parts.slice(1).map(part => part.inlineData), [
      { mimeType: "image/png", data: Buffer.from(png(10).data).toString("base64") },
      { mimeType: "image/png", data: Buffer.from(png(12).data).toString("base64") }
    ]);
    for (const images of [[], [png(), png(), png()], [png(600_001)], [{ mimeType: "image/jpeg", data: png().data }],
      [{ mimeType: "image/png", data: new Uint8Array(64) }], [{ mimeType: "image/png", data: "iVBOR" }]]) {
      await assert.rejects(new GeminiProvider("key").generateText({ ...request, images: images as never }), /Invalid provider request/);
    }
    assert.equal(bodies.length, 2);
    globalThis.fetch = async () => Response.json({ ...payload,
      candidates: [{ finishReason: "STOP", content: { parts: [{ text: "x" }, { inlineData: { mimeType: "image/png", data: "" } }] } }] });
    await assert.rejects(new GeminiProvider("key").generateText({ ...request, images: [png()] }), /Invalid Gemini response/);
  } finally { globalThis.fetch = original; }
});

test("non-Gemini adapters reject image input before any request", async () => {
  const { OpenAIProvider } = await import("./openai-provider.js");
  const { AnthropicProvider } = await import("./anthropic-provider.js");
  let calls = 0;
  const fetcher: typeof fetch = async () => { calls++; return Response.json({}); };
  for (const adapter of [new OpenAIProvider("key", { fetch: fetcher }), new AnthropicProvider("key", { fetch: fetcher })]) {
    await assert.rejects(adapter.generateText({ ...request, images: [png()] }), /Invalid provider request/);
  }
  assert.equal(calls, 0);
});

test("gateway reserves a fixed token charge per image and enforces image limits", async () => {
  const reserved: number[] = [];
  const ledger = {
    reserveUsage(_p: string, _m: string, _v: string, cost: number, tokens: number) {
      reserved.push(tokens);
      return { id: `r${reserved.length}`, reservedMicrousd: cost, reservedTokens: tokens };
    },
    settleUsage: () => true,
    markUsageUnknown() {}
  };
  const seen: number[] = [];
  const provider = { async generateText(req: { images?: unknown[] }) {
    seen.push(req.images?.length ?? 0);
    return { text: "ok", inputTokens: 1_100 + 1_290 * (req.images?.length ?? 1), outputTokens: 2 };
  } };
  const gateway = new BudgetGateway({ ledger, provider,
    pricing: { provider: "gemini", model: "model", version: "v1", inputMicrousdPerMillionTokens: 1_000_000, outputMicrousdPerMillionTokens: 1_000_000 },
    limits: { dailyBudgetMicrousd: 100_000, dailyTokenBudget: 100_000, maxInputTokens: 1_100, maxInputBytes: 50,
      maxOutputTokens: 10, maxResponseBytes: 100, maxTimeoutMs: 100 } });
  await assert.rejects(gateway.call(request), /Gateway call failed/, "image tokens without images exceed the text cap");
  await gateway.call({ ...request, images: [png()] });
  await gateway.call({ ...request, images: [png(), png()] });
  assert.deepEqual(reserved, [1_110, 1_110 + 1_290, 1_110 + 2_580]);
  assert.deepEqual(seen, [0, 1, 2]);
  for (const images of [[png(), png(), png()], [png(600_001)], []]) {
    await assert.rejects(gateway.call({ ...request, images }), /Invalid gateway request/);
  }
  assert.equal(reserved.length, 3, "invalid images never reserve");
});

const studioConfig = { geminiModel: "gemini-3.5-flash-lite", priceTableVersion: "v1",
  inputUsdPerMillion: .3, outputUsdPerMillion: 2.5, dailyBudgetMicrousd: 5_000_000, dailyTokenBudget: 2_000_000 };

test("free 5xx responses preserve Retry-After and back off across restarts without becoming a quota or a paid call", async t => {
  t.mock.timers.enable({apis:["Date"],now:Date.UTC(2026,0,10)});
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  let attempts = 0;
  t.mock.method(globalThis,"fetch",async () => {
    attempts++;
    if (attempts === 1) return new Response(null,{status:503,headers:{"Retry-After":new Date(Date.now()+135_000).toUTCString()}});
    if (attempts === 3) return Response.json(payload);
    return new Response(null,{status:502});
  });
  const restart = () => {
    const router = route(db,new GeminiProvider("key",{disableThinking:true}),{async generateText(){assert.fail("paid spillover");}});
    return plannerProvider(studioConfig,db,quotaLimited(db,router),60_000,router,{freeTier:true});
  };
  await assert.rejects(restart().studio(request),{cause:"http-server"});
  t.mock.timers.tick(134_999);
  assert.equal(restart().studioReady(),false);
  await assert.rejects(restart().studio(request),QuotaDeferredError);
  assert.equal(attempts,1);
  t.mock.timers.tick(1);
  await assert.rejects(restart().studio(request),{cause:"http-server"});
  t.mock.timers.tick(119_999);
  assert.equal(restart().freeReady(),false);
  t.mock.timers.tick(1);
  assert.equal((await restart().studio(request)).text,"ok");
  await assert.rejects(restart().studio(request),{cause:"http-server"});
  t.mock.timers.tick(60_000);
  assert.equal(restart().freeReady(),true,"successful calls reset the exponential backoff");
  assert.equal(attempts,4);
  assert.equal(JSON.parse(db.getArchitectMeta("gemini-router-v1")!).paid.requests,0);
});

test("a refused free vision response reports only the cause and keeps its full unknown reservation", async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  const logs:string[] = [];
  t.mock.method(console,"warn",(message:string) => { logs.push(message); });
  const router = route(db,{
    async generateText() { throw new Error("private response",{cause:"max-tokens"}); }
  },{ async generateText() { assert.fail("paid spillover"); } });
  const config = { ...studioConfig,dailyTokenBudget:11_058 };
  const studio = plannerProvider(config,db,router,60_000,router,{freeTier:true});
  await assert.rejects(studio.see({systemPrompt:"s",userMessage:"private image",images:[png()],maxOutputTokens:768,timeoutMs:45_000}),
    {message:"Gateway call failed",cause:"max-tokens"});
  assert.deepEqual(logs,["Architect llm vision failed (max-tokens)"]);
  assert.equal(db.reserveUsage("gemini","flash","free-tier-v1",0,1,config),undefined);
  assert.equal(JSON.parse(db.getArchitectMeta("gemini-router-v1")!).paid.requests,0);
});

test("routine visual critique remains on free multimodal key through quota exhaustion", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  const free: { model: string; images: number }[] = [], paid: string[] = [];
  let quota = false;
  const provider = quotaLimited(db, { async generateText(req) {
    free.push({ model: req.model, images: req.images?.length ?? 0 });
    if (quota) throw new ProviderQuotaError("short", 3_600_000);
    return { text: "free view", inputTokens: 2_000, outputTokens: 50 };
  } });
  const pool = { async generateText(req: { model: string; images?: unknown[] }) {
    paid.push(`${req.model}:${req.images?.length ?? 0}`);
    return { text: "expert view", inputTokens: 2_000, outputTokens: 50 };
  } };
  const router = route(db, provider, pool);
  const studio = () => plannerProvider(studioConfig, db, router, 60_000, router);
  const vision = { systemPrompt: "s", userMessage: "u", images: [png()], maxOutputTokens: 1_000, timeoutMs: 30_000 };
  assert.equal(studio().visionReady(), true);
  assert.deepEqual(await studio().see(vision), { text: "free view", model: "gemini-3.5-flash-lite" });
  assert.equal(studio().visionReady(), false);
  assert.equal(await studio().see(vision), undefined);
  t.mock.timers.tick(5 * 60_000);
  assert.equal(await studio().see(vision), undefined, "6 minute minimum gap");
  t.mock.timers.tick(60_000);
  quota = true;
  await assert.rejects(studio().see(vision), ProviderQuotaError);
  t.mock.timers.tick(6 * 60_000);
  assert.equal(studio().visionReady(), false);
  assert.equal(await studio().see(vision), undefined);
  assert.deepEqual(free, [{ model: "gemini-3.5-flash-lite", images: 1 }, { model: "gemini-3.5-flash-lite", images: 1 }]);
  assert.deepEqual(paid, []);
  t.mock.timers.tick(6 * 60_000);
  assert.equal(studio().visionReady(), false, "free tier remains paused");
  assert.equal(await plannerProvider(studioConfig, db, provider, 60_000).see(vision), undefined);
});

test("routine studio drafting uses the free provider with a wider input window", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  const paid: string[] = [];
  const pool = { async generateText(req: { model: string }) { paid.push(req.model); return { text: "script", inputTokens: 5_000, outputTokens: 100 }; } };
  const freeModels: string[] = [];
  const free = { async generateText(req: { model: string }) {
    freeModels.push(req.model);
    return { text: "script", inputTokens: 5_000, outputTokens: 100 };
  } };
  const router = route(db, free, pool);
  const studio = () => plannerProvider(studioConfig, db, router, 60_000, router);
  assert.equal(plannerProvider(studioConfig, db, free, 60_000).studioReady(), true);
  assert.equal(studio().studioReady(), true);
  const large = { systemPrompt: "spec ".repeat(2_000), userMessage: "x".repeat(8_000), maxOutputTokens: 8_192, timeoutMs: 90_000 };
  const other = new BotDatabase(":memory:");
  t.after(() => other.close());
  await assert.rejects(plannerProvider(studioConfig, other, free, 60_000, router).architect(large), /Invalid gateway request/);
  const response = await studio().studio(large);
  assert.equal(response.model, "gemini-3.5-flash-lite");
  assert.equal((await studio().studio(large)).model, "gemini-3.5-flash-lite");
  assert.deepEqual(freeModels, ["gemini-3.5-flash-lite", "gemini-3.5-flash-lite"]);
  assert.deepEqual(paid, []);
  await assert.rejects(studio().studio({ ...large, userMessage: "x".repeat(33_000) }), /Invalid gateway request/);
});

test("short free commissions fit the planning window; an unknown result stays charged without retrying", async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  const logs:string[] = [];
  t.mock.method(console,"warn",(message:string) => { logs.push(message); });
  let calls = 0;
  const router = route(db,{async generateText() {
    calls++;
    throw new Error("private details",{cause:"http-server"});
  }},{async generateText() { assert.fail("paid spillover"); }});
  const planner = plannerProvider({...studioConfig,dailyTokenBudget:10_000},db,router,60_000,router,{freeTier:true});
  const brief = {systemPrompt:"s",userMessage:"u",maxOutputTokens:512,timeoutMs:15_000};
  await assert.rejects(planner.studio(brief),{cause:"http-server"});
  assert.deepEqual(logs,["Architect llm studio failed (http-server)"]);
  await assert.rejects(planner.studio(brief),{cause:"budget"});
  assert.equal(calls,1);
});

test("only a completed grand landmark with conflicting free image verdicts can charge the flagship", async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  const models: string[] = [];
  const free = { async generateText() { return { text: "{}", inputTokens: 100, outputTokens: 8 }; } };
  const paid = { async generateText(req: { model: string }) {
    models.push(req.model);
    return { text: "{}", inputTokens: 2_000, outputTokens: 50 };
  } };
  const planner = (limit: number) => {
    const router = route(db, free, paid, limit);
    return plannerProvider({ ...studioConfig, dailyBudgetMicrousd: 2_000_000 }, db, router, 60_000, router, { freeTier: true });
  };
  const evidence = { kind: "landmark-multimodal-audit", grand: true, completion: 99, previewScore: 9, builtScore: 5 } as const;
  const audit = { ...request, images: [png()] };
  assert.equal(await planner(0).milestone(evidence, audit), undefined);
  assert.equal(await planner(2).milestone({ ...evidence, builtScore: 8 }, audit), undefined);
  await planner(2).architect(request);
  await planner(2).review("{}");
  assert.deepEqual(models, []);
  assert.ok(await planner(2).milestone(evidence, audit));
  assert.deepEqual(models, ["gemini-3.1-pro-preview"]);
});

test("local quota deferrals consume neither the shared token budget nor USD", async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  const provider = { async generateText(): Promise<never> { throw new QuotaDeferredError("free", Date.now() + 60_000); } };
  const limits = { dailyBudgetMicrousd: 1, dailyTokenBudget: 10_000 };
  const planner = plannerProvider({ ...studioConfig, ...limits }, db, provider, 60_000, undefined, { freeTier: true });
  await assert.rejects(planner.call(request), QuotaDeferredError);
  assert.ok(db.reserveUsage("gemini", "pro", "v1", 1, 10_000, limits));
});

test("free-key planner calls stay out of the Tier-1 USD cap but keep the token budget", async () => {
  const db = new BotDatabase(":memory:");
  try {
    const provider = { async generateText() { return { text: "{}", inputTokens: 900, outputTokens: 20 }; } };
    const config = { geminiModel: "gemini-3.5-flash-lite", priceTableVersion: "v1",
      inputUsdPerMillion: .3, outputUsdPerMillion: 2.5, dailyBudgetMicrousd: 100, dailyTokenBudget: 200000 };
    const request = { model: "gemini-3.5-flash-lite", systemPrompt: "s", userMessage: "u", maxOutputTokens: 500, timeoutMs: 10_000 };
    await assert.rejects(plannerProvider(config, db, provider, 60_000).call(request),
      (error: Error) => error.cause === "budget");
    const fresh = new BotDatabase(":memory:");
    try {
      assert.ok(await plannerProvider(config, fresh, provider, 60_000, undefined, { freeTier: true }).call(request));
    } finally { fresh.close(); }
  } finally { db.close(); }
});
