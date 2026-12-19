import { strict as assert } from "node:assert";
import { test } from "node:test";
import { GeminiQuotaRouter, nextQuotaReset, QUOTA_RESET_MARGIN_MS, QuotaDeferredError } from "./index.js";

function fixture(options: { rpm?: number; tpm?: number; rpd?: number; paidRequests?: number; paidTokens?: number } = {}) {
  const meta = new Map<string, string>();
  const calls = { free: 0, paid: 0 };
  const free = { async generateText(request: { model: string }) {
    calls.free++;
    return { text: "free", inputTokens: 10, outputTokens: 5 };
  } };
  const paid = { async generateText(request: { model: string }) {
    calls.paid++;
    return { text: "paid", inputTokens: 10, outputTokens: 5 };
  } };
  let now = Date.UTC(2026, 0, 1);
  const router = new GeminiQuotaRouter({
    freeProvider: free,
    paidProvider: paid,
    freeModel: "gemini-flash-lite",
    paidModel: "gemini-pro",
    store: { get: key => meta.get(key), set: (key, value) => meta.set(key, value) },
    freeLimits: { rpm: options.rpm ?? 10, tpm: options.tpm ?? 10_000, rpd: options.rpd ?? 100 },
    paidLimits: { maxRequestsPerUtcDay: options.paidRequests ?? 1, maxTokensPerUtcDay: options.paidTokens ?? 2_000 },
    now: () => now
  });
  return { router, calls, setNow: (value: number) => { now = value; } };
}

const request = { model: "ignored", systemPrompt: "s", userMessage: "u", maxOutputTokens: 50, timeoutMs: 100 };
const synthesis = { kind: "novel-tool-synthesis", existingSkill: false, failedFreeTrials: 2 } as const;

test("routine generation stays on free provider and rate-limit exhaustion defers without paid spillover", async () => {
  const { router, calls } = fixture({ rpm: 1 });
  assert.equal((await router.generateText(request)).text, "free");
  await assert.rejects(router.generateText(request), QuotaDeferredError);
  assert.deepEqual(calls, { free: 1, paid: 0 });
});

test("paid escalation requires an explicit reason and enforces daily request and token budgets", async () => {
  const paidRequest = { ...request, model: "gemini-pro", responseFormat: "json" as const };
  const tokenLimited = fixture({ paidRequests: 2, paidTokens: 1_500 });
  await assert.rejects(tokenLimited.router.escalate({ ...synthesis, existingSkill: true }, paidRequest), /not authorized/);
  await assert.rejects(tokenLimited.router.escalate(synthesis, { ...paidRequest, model: "gemini-flash-lite" }), /not authorized/);
  await assert.rejects(tokenLimited.router.escalate({ kind: "landmark-multimodal-audit", grand: true,
    previewScore: 9, builtScore: 4, completion: 100 }, paidRequest), /not authorized/);
  assert.equal((await tokenLimited.router.escalate(synthesis, paidRequest)).text, "paid");
  await assert.rejects(tokenLimited.router.escalate(synthesis, paidRequest), /circuit breaker/);
  assert.deepEqual(tokenLimited.calls, { free: 0, paid: 1 });
  const requestLimited = fixture({ paidRequests: 1, paidTokens: 3_000 });
  await requestLimited.router.escalate({ kind: "heuristic-evolution", reviewedBuilds: 26, regressions: 4 }, paidRequest);
  await assert.rejects(requestLimited.router.escalate({ kind: "macro-civilization-planning", founding: true, newDistricts: 4 },
    paidRequest), /circuit breaker/);
  assert.deepEqual(requestLimited.calls, { free: 0, paid: 1 });
  requestLimited.setNow(Date.UTC(2026, 0, 2));
  await requestLimited.router.escalate(synthesis, paidRequest);
  assert.equal(requestLimited.calls.paid, 2);
});

test("an overlong flagship result trips the persisted breaker even with remaining requests and tokens", async () => {
  let now = Date.UTC(2026,0,1,15);
  const store = new Map<string,string>();
  let calls = 0;
  const resume = () => new GeminiQuotaRouter({
    freeProvider:{ async generateText() { return {text:"routine",inputTokens:10,outputTokens:5}; } },
    paidProvider:{ async generateText() {
      calls++;
      return {text:"unexpectedly long",inputTokens:500,outputTokens:10_000};
    } },
    store:{ get:key => store.get(key),set:(key,value) => store.set(key,value) },
    freeModel:"flash",paidModel:"pro",freeLimits:{rpm:10,tpm:250_000,rpd:1_000},
    paidLimits:{maxRequestsPerUtcDay:2,maxTokensPerUtcDay:48_000},now:() => now
  });
  const input = {...request,model:"pro",responseFormat:"json" as const};
  await assert.rejects(resume().escalate(synthesis,input));
  assert.equal(JSON.parse(store.get("gemini-router-v1")!).paid.tokens,10_500);
  await assert.rejects(resume().escalate(synthesis,input),QuotaDeferredError);
  assert.equal(calls,1);
  assert.equal((await resume().generateText(request)).text,"routine");
  now = Date.UTC(2026,0,2);
  assert.equal(resume().canEscalate(synthesis,input),true);
});

test("a grand audit accepts fractional verdicts only at a real three-point disagreement", async () => {
  const { router, calls } = fixture({ paidTokens: 5_000 });
  const audit = {kind:"landmark-multimodal-audit",grand:true,completion:96,previewScore:8.5,builtScore:5.5} as const;
  const input = {...request,model:"gemini-pro",responseFormat:"json" as const,
    images:[{mimeType:"image/png" as const,data:Uint8Array.of(137,80,78,71,13,10,26,10)}]};
  for (const builtScore of [5.6,Number.NaN,0]) {
    await assert.rejects(router.escalate({...audit,builtScore},input),/not authorized/);
  }
  await router.escalate(audit,input);
  assert.equal(calls.paid,1);
});

test("the next TPM slot waits for enough tokens, not just the oldest request", async () => {
  const { router, setNow } = fixture({ tpm: 1_100 });
  const start = Date.UTC(2026, 0, 1);
  await router.generateText({ ...request, maxOutputTokens: 10 });
  setNow(start + 1_000);
  await router.generateText({ ...request, maxOutputTokens: 10 });
  assert.equal(router.nextReadyAt(1_099), start + 61_000);
  await assert.rejects(router.generateText(request), QuotaDeferredError);
});

test("a full day fits SQLite metadata, including a rejected grounded call that does not pause planning", async () => {
  const state = new Map<string, string>();
  const start = Date.UTC(2026, 0, 1);
  let now = start;
  const router = new GeminiQuotaRouter({
    freeProvider: { async generateText(req) {
      if (req.grounding) {
        assert.equal(req.model, "research");
        throw Object.assign(new Error("search quota"), { scope: "daily" });
      }
      assert.equal(req.model, "flash");
      return { text: "ok", inputTokens: 11, outputTokens: 2 };
    } },
    store: { get: key => state.get(key), set: (key, value) => state.set(key, value) },
    freeModel: "flash", freeAlternates: ["research"], paidModel: "pro",
    freeLimits: { rpm: 10, tpm: 250_000, rpd: 1_000 },
    paidLimits: { maxRequestsPerUtcDay: 0, maxTokensPerUtcDay: 0 }, now: () => now
  });
  await assert.rejects(router.generateText({ ...request, model: "research", grounding: true }), /search quota/);
  assert.equal(router.nextReadyAt(), start);
  await assert.rejects(router.generateText({ ...request, grounding: true }), QuotaDeferredError);
  for (let n = 1; n < 1_000; n++) {
    now += 10_000;
    await router.generateText(request);
  }
  assert.ok(Buffer.byteLength(state.get("gemini-router-v1")!) < 65_536);
  assert.equal(router.nextReadyAt(), start + 86_400_000);
});

test("free request/day windows expire and quota state survives router recreation", async () => {
  const state = new Map<string, string>();
  let now = Date.UTC(2026, 0, 1);
  const make = () => new GeminiQuotaRouter({
    freeProvider: { async generateText() { return { text: "ok", inputTokens: 1, outputTokens: 1 }; } },
    store: { get: key => state.get(key), set: (key, value) => state.set(key, value) },
    freeModel: "flash", paidModel: "pro", freeLimits: { rpm: 1, tpm: 10_000, rpd: 1 },
    paidLimits: { maxRequestsPerUtcDay: 0, maxTokensPerUtcDay: 0 }, now: () => now
  });
  const router = make();
  await router.generateText(request);
  await assert.rejects(make().generateText(request), QuotaDeferredError);
  now += 86_400_001;
  assert.equal((await make().generateText(request)).text, "ok");
});

test("the queue orders waiting calls by priority without reordering an active request", async () => {
  const order: string[] = [];
  let release!: () => void;
  const blocker = new Promise<void>(resolve => { release = resolve; });
  const router = new GeminiQuotaRouter({
    freeProvider: { async generateText(input) {
      order.push(input.userMessage);
      if (input.userMessage === "first") await blocker;
      return { text: input.userMessage, inputTokens: 1, outputTokens: 1 };
    } },
    store: { get: () => undefined, set: () => {} },
    freeModel: "flash", paidModel: "pro", freeLimits: { rpm: 10, tpm: 10_000, rpd: 100 },
    paidLimits: { maxRequestsPerUtcDay: 0, maxTokensPerUtcDay: 0 }
  });
  const first = router.requestFree({ ...request, userMessage: "first" });
  await new Promise(resolve => setImmediate(resolve));
  const low = router.requestFree({ ...request, userMessage: "low" }, "low");
  const high = router.requestFree({ ...request, userMessage: "high" }, "high");
  release();
  await Promise.all([first, low, high]);
  assert.deepEqual(order, ["first", "high", "low"]);
});

test("provider Retry-After blocks the free tier and never triggers paid usage", async () => {
  let now = Date.UTC(2026, 0, 1);
  const state = new Map<string, string>();
  const calls = { free: 0, paid: 0 };
  const router = new GeminiQuotaRouter({
    freeProvider: { async generateText() {
      calls.free++;
      throw Object.assign(new Error("quota"), { scope: "short", retryAfterMs: 120_000 });
    } },
    paidProvider: { async generateText() { calls.paid++; return { text: "paid", inputTokens: 1, outputTokens: 1 }; } },
    store: { get: key => state.get(key), set: (key, value) => state.set(key, value) },
    freeModel: "flash", paidModel: "pro", freeLimits: { rpm: 10, tpm: 10_000, rpd: 100 },
    paidLimits: { maxRequestsPerUtcDay: 10, maxTokensPerUtcDay: 10_000 }, now: () => now
  });
  await assert.rejects(router.generateText(request), /quota/);
  assert.equal(router.nextReadyAt(), now + 120_000);
  await assert.rejects(router.generateText(request), QuotaDeferredError);
  assert.deepEqual(calls, { free: 1, paid: 0 });
  now += 120_001;
  await assert.rejects(router.generateText(request), /quota/);
  assert.equal(calls.paid, 0);
});

test("the quota day ends at Pacific midnight, also on days with a clock change", () => {
  const at = (iso: string) => Date.parse(iso);
  assert.equal(nextQuotaReset(at("2026-12-19T12:00:00Z")), at("2026-12-20T08:00:00Z"));
  assert.equal(nextQuotaReset(at("2026-07-01T12:00:00Z")), at("2026-07-02T07:00:00Z"));
  assert.equal(nextQuotaReset(at("2026-12-19T08:00:00Z")), at("2026-12-20T08:00:00Z"));
  assert.equal(nextQuotaReset(at("2026-12-19T07:59:59.999Z")), at("2026-12-19T08:00:00Z"));
  // The 23-hour day (clocks go forward on 2026-03-08) and the 25-hour day (clocks go back on 2026-11-01).
  assert.equal(nextQuotaReset(at("2026-03-08T05:00:00Z")), at("2026-03-08T08:00:00Z"));
  assert.equal(nextQuotaReset(at("2026-03-08T09:00:00Z")), at("2026-03-09T07:00:00Z"));
  assert.equal(nextQuotaReset(at("2026-11-01T06:00:00Z")), at("2026-11-01T07:00:00Z"));
  assert.equal(nextQuotaReset(at("2026-11-01T08:00:00Z")), at("2026-11-02T08:00:00Z"));
});

function dailyFixture(start: number) {
  let now = start;
  const state = new Map<string, string>();
  const calls = { free: 0, paid: 0 };
  const router = new GeminiQuotaRouter({
    freeProvider: { async generateText() {
      calls.free++;
      throw Object.assign(new Error("quota"), { scope: "daily" });
    } },
    paidProvider: { async generateText() { calls.paid++; return { text: "paid", inputTokens: 1, outputTokens: 1 }; } },
    store: { get: key => state.get(key), set: (key, value) => state.set(key, value) },
    freeModel: "flash", paidModel: "pro", freeLimits: { rpm: 10, tpm: 10_000, rpd: 100 },
    paidLimits: { maxRequestsPerUtcDay: 10, maxTokensPerUtcDay: 10_000 }, now: () => now
  });
  return { router, state, calls, setNow: (value: number) => { now = value; } };
}

test("a used-up free day blocks until the next Pacific midnight instead of 24 hours, and never spills to paid", async () => {
  const start = Date.UTC(2026, 11, 19, 12);
  const { router, calls, setNow } = dailyFixture(start);
  await assert.rejects(router.generateText(request), /quota/);
  const refill = Date.UTC(2026, 11, 20, 8) + QUOTA_RESET_MARGIN_MS;
  assert.equal(router.nextReadyAt(), refill);
  assert.ok(refill < start + 86_400_000);
  setNow(refill - 1);
  await assert.rejects(router.generateText(request), QuotaDeferredError);
  assert.equal(calls.free, 1);
  setNow(refill);
  await assert.rejects(router.generateText(request), /quota/);
  assert.deepEqual(calls, { free: 2, paid: 0 });
});

test("a 24 hour daily block stored by an older release is cut back to the refill after the failing call, once", async () => {
  const failedAt = Date.UTC(2026, 11, 19, 2, 24);
  const { router, state, setNow } = dailyFixture(failedAt);
  await assert.rejects(router.generateText(request), /quota/);
  const legacy = (until: number, search = 0) => {
    const stored = JSON.parse(state.get("gemini-router-v1")!);
    stored.free.blockedUntil = until;
    stored.free.searchUntil = search;
    state.set("gemini-router-v1", JSON.stringify(stored));
  };
  // The refill at 08:00 UTC already passed when this runs at 12:51 UTC.
  legacy(failedAt + 86_400_000, failedAt + 86_400_000);
  setNow(Date.UTC(2026, 11, 19, 12, 51));
  assert.equal(router.nextReadyAt(), failedAt + 86_400_000);
  assert.equal(router.releaseLegacyDailyBlock(), true);
  assert.ok(router.nextReadyAt() <= Date.UTC(2026, 11, 19, 12, 51));
  assert.equal(router.releaseLegacyDailyBlock(), false);
  // A call from 10:00 UTC is refilled only on the next day's 08:00 UTC; it is cut back to that, not released.
  const later = Date.UTC(2026, 11, 19, 10);
  legacy(later + 86_400_000);
  assert.equal(router.releaseLegacyDailyBlock(), true);
  assert.equal(router.nextReadyAt(), Date.UTC(2026, 11, 20, 8) + QUOTA_RESET_MARGIN_MS);
  // Short blocks stay as they are.
  legacy(Date.UTC(2026, 11, 19, 12, 51) + 32 * 60_000);
  assert.equal(router.releaseLegacyDailyBlock(), false);
  assert.equal(router.nextReadyAt(), Date.UTC(2026, 11, 19, 12, 51) + 32 * 60_000);
});

/** A router whose free models take turns; `exhausted` lists the models whose daily quota the provider reports as used up. */
function ladderFixture(start: number, options: { ladder?: string[]; short?: Set<string> } = {}) {
  let now = start;
  const state = new Map<string, string>();
  const exhausted = new Set<string>(), seen: string[] = [], paid: string[] = [];
  const router = new GeminiQuotaRouter({
    freeProvider: { async generateText(call) {
      seen.push(call.model);
      if (exhausted.has(call.model)) throw Object.assign(new Error("quota"), { scope: "daily" });
      if (options.short?.has(call.model)) throw Object.assign(new Error("quota"), { scope: "short", retryAfterMs: 120_000 });
      return { text: call.model, inputTokens: 1, outputTokens: 1 };
    } },
    paidProvider: { async generateText() { paid.push("paid"); return { text: "paid", inputTokens: 1, outputTokens: 1 }; } },
    store: { get: key => state.get(key), set: (key, value) => state.set(key, value) },
    freeModel: "flash", freeAlternates: ["lite-a", "lite-b"], freeLadder: options.ladder ?? ["lite-a", "lite-b", "flash"],
    paidModel: "pro", freeLimits: { rpm: 10, tpm: 10_000, rpd: 100 },
    paidLimits: { maxRequestsPerUtcDay: 10, maxTokensPerUtcDay: 10_000 }, now: () => now
  });
  const ask = (model: string) => router.generateText({ ...request, model });
  return { router, state, exhausted, seen, paid, ask, setNow: (value: number) => { now = value; } };
}

test("a daily quota used up on one free model moves the work to the next; only when every model is used up does the key wait", async () => {
  const start = Date.UTC(2026, 11, 19, 12);
  const { router, exhausted, seen, paid, ask, setNow } = ladderFixture(start);
  exhausted.add("lite-a");
  assert.equal((await ask("lite-a")).text, "lite-b", "the same request runs on the next model");
  assert.deepEqual(seen, ["lite-a", "lite-b"]);
  assert.ok(router.nextReadyAt() <= start, "the key as a whole is not paused");
  assert.equal((await ask("lite-a")).text, "lite-b");
  assert.deepEqual(seen.slice(2), ["lite-b"], "a model that is used up is not asked again");
  exhausted.add("lite-b");
  assert.equal((await ask("lite-a")).text, "flash");
  exhausted.add("flash");
  await assert.rejects(ask("lite-a"), /quota/);
  const refill = Date.UTC(2026, 11, 20, 8) + QUOTA_RESET_MARGIN_MS;
  assert.equal(router.nextReadyAt(), refill, "with every model used up the key waits for the refill");
  const asked = seen.length;
  setNow(refill - 1);
  await assert.rejects(ask("lite-a"), QuotaDeferredError);
  assert.equal(seen.length, asked, "and nothing is asked until then");
  exhausted.clear();
  setNow(refill);
  assert.equal((await ask("lite-a")).text, "lite-a", "the preferred model is back after the refill");
  assert.deepEqual(paid, [], "the paid key is never a stand-in");
});

test("a short quota error still pauses the whole free key, and a model outside the ladder is not stood in for", async () => {
  const start = Date.UTC(2026, 11, 19, 12);
  const short = ladderFixture(start, { short: new Set(["lite-a"]) });
  await assert.rejects(short.ask("lite-a"), /quota/);
  assert.deepEqual(short.seen, ["lite-a"]);
  assert.ok(short.router.nextReadyAt() >= start + 60_000, "the key rests, whichever model is next in line");

  const outside = ladderFixture(start, { ladder: ["lite-a", "lite-b"] });
  outside.exhausted.add("flash");
  await assert.rejects(outside.ask("flash"), /quota/);
  assert.deepEqual(outside.seen, ["flash"], "no stand-in for a model that is not on the ladder");
  assert.equal(outside.router.nextReadyAt(1, "flash"), Date.UTC(2026, 11, 20, 8) + QUOTA_RESET_MARGIN_MS);
});

test("a daily block stored before the ladder moves onto the model all calls went to, once", async () => {
  const start = Date.UTC(2026, 11, 19, 12);
  const { router, state, exhausted, seen, ask } = ladderFixture(start);
  exhausted.add("flash");
  exhausted.add("lite-a");
  exhausted.add("lite-b");
  await assert.rejects(ask("lite-a"), /quota/);
  exhausted.clear();
  const refill = Date.UTC(2026, 11, 20, 8) + QUOTA_RESET_MARGIN_MS;
  const stored = JSON.parse(state.get("gemini-router-v1")!);
  stored.free.blockedUntil = refill;
  delete stored.free.models;
  state.set("gemini-router-v1", JSON.stringify(stored));
  assert.equal(router.nextReadyAt(), refill);
  assert.equal(router.moveDailyBlock("not-on-the-ladder"), false);
  assert.equal(router.moveDailyBlock("lite-a"), true);
  assert.ok(router.nextReadyAt() <= start, "the key is free again");
  seen.length = 0;
  assert.equal((await ask("lite-a")).text, "lite-b", "the work goes to the next model at once");
  assert.deepEqual(seen, ["lite-b"]);
  assert.equal(router.moveDailyBlock("lite-a"), false, "a block that is gone is not moved again");
});

test("a ladder may only name free models", () => {
  const options = { freeProvider: { async generateText() { return { text: "", inputTokens: 1, outputTokens: 1 }; } }, store: { get: () => undefined, set: () => undefined },
    freeModel: "flash", paidModel: "pro", freeLimits: { rpm: 10, tpm: 10_000, rpd: 100 }, paidLimits: { maxRequestsPerUtcDay: 1, maxTokensPerUtcDay: 1_000 } };
  assert.doesNotThrow(() => new GeminiQuotaRouter({ ...options, freeLadder: ["flash"] }));
  assert.throws(() => new GeminiQuotaRouter({ ...options, freeLadder: ["flash", "pro"] }), /Invalid Gemini router configuration/);
  assert.throws(() => new GeminiQuotaRouter({ ...options, freeLadder: ["flash", "unlisted"] }), /Invalid Gemini router configuration/);
});
