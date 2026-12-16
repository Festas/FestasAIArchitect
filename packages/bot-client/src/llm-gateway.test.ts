import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { LLMProvider } from "@festas/shared";
import { ChatService } from "./chat-service.js";
import { BotDatabase } from "./database.js";
import { BudgetGateway } from "./llm-gateway.js";

const request = { model: "model", systemPrompt: "system", userMessage: "hello", maxOutputTokens: 10, timeoutMs: 100 };
const pricing = { provider: "test", model: "model", version: "v1", inputMicrousdPerMillionTokens: 1_000_000, outputMicrousdPerMillionTokens: 2_000_000 };
const limits = { dailyBudgetMicrousd: 1120, dailyTokenBudget: 1110, maxInputTokens: 1100, maxInputBytes: 100, maxOutputTokens: 10, maxResponseBytes: 100, maxTimeoutMs: 100 };
const response = { text: "ok", inputTokens: 5, outputTokens: 2 };
const provider: LLMProvider = { async generateText() { return response; } };

test("reserves atomically across gateways and settles actual usage", async () => {
  const db = new BotDatabase(":memory:");
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  let calls = 0;
  const slow: LLMProvider = { async generateText() { calls++; await pending; return response; } };
  const sharedLimits = { ...limits, dailyBudgetMicrousd: 1129, dailyTokenBudget: 1117 };
  const first = new BudgetGateway({ ledger: db, provider: slow, pricing, limits: sharedLimits });
  const second = new BudgetGateway({ ledger: db, provider, pricing, limits: sharedLimits });
  const call = first.call(request);
  await assert.rejects(second.call(request), /budget/i);
  assert.equal(calls, 1);
  release();
  assert.deepEqual(await call, response);
  assert.deepEqual(await second.call(request), response);
  db.close();
});

test("unknown results retain the reservation and do not leak provider errors", async () => {
  for (const result of [
    () => Promise.reject(new Error("secret")),
    () => Promise.resolve({ text: "x", inputTokens: 1101, outputTokens: 1 }),
    () => Promise.resolve({ text: "x", inputTokens: 1, outputTokens: 11 }),
    () => Promise.resolve({ text: "x", inputTokens: NaN, outputTokens: 1 }),
    () => new Promise<never>(() => {})
  ]) {
    const db = new BotDatabase(":memory:");
    const gateway = new BudgetGateway({ ledger: db, provider: { generateText: result }, pricing, limits });
    await assert.rejects(gateway.call(request), (error: Error) => !error.message.includes("secret"));
    await assert.rejects(new BudgetGateway({ ledger: db, provider, pricing, limits }).call(request), /budget/i);
    db.close();
  }
});

test("validates request, configuration, response size, and settlement", async () => {
  const db = new BotDatabase(":memory:");
  assert.throws(() => new BudgetGateway({ ledger: db, provider, pricing: { ...pricing, inputMicrousdPerMillionTokens: 0 }, limits }));
  const gateway = new BudgetGateway({ ledger: db, provider, pricing, limits });
  await assert.rejects(gateway.call({ ...request, model: "other" }));
  await assert.rejects(gateway.call({ ...request, timeoutMs: 101 }));
  await assert.rejects(gateway.call({ ...request, userMessage: "x".repeat(101) }));
  const oversize = new BudgetGateway({ ledger: db, provider: { async generateText() { return { ...response, text: "x".repeat(101) }; } }, pricing, limits });
  await assert.rejects(oversize.call(request));
  await assert.rejects(gateway.call(request), /budget/i);
  db.close();

  const ledger = {
    reserveUsage: () => ({ id: "x", reservedMicrousd: 1120, reservedTokens: 1110 }),
    settleUsage: () => false,
    markUsageUnknown: () => {}
  };
  await assert.rejects(new BudgetGateway({ ledger, provider, pricing, limits }).call(request));
});

test("shares the ledger with independently reserved chat usage", async () => {
  const db = new BotDatabase(":memory:");
  const chat = db.reserveUsage("gemini", "chat", "v1", 1, 1, limits);
  assert.ok(chat);
  const gateway = new BudgetGateway({ ledger: db, provider, pricing, limits });
  await assert.rejects(gateway.call(request), /budget/i);
  assert.equal(db.settleUsage(chat.id, 0, 0), true);
  assert.deepEqual(await gateway.call(request), response);
  db.close();
});

test("ChatService and gateway compete for the same database budget", async () => {
  const db = new BotDatabase(":memory:");
  const sharedLimits = { ...limits, dailyBudgetMicrousd: 1_500, dailyTokenBudget: 1_500 };
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  const gateway = new BudgetGateway({ ledger: db, provider: { async generateText() { await wait; return response; } }, pricing, limits: sharedLimits });
  const pending = gateway.call(request);
  let chatCalls = 0;
  const chat = new ChatService({
    db, provider: { async generateText() { chatCalls++; return response; } }, model: "chat",
    priceTableVersion: "v1", dailyBudgetMicrousd: 1_500, dailyTokenBudget: 1_500,
    inputUsdPerMillion: 1, outputUsdPerMillion: 2
  });
  await chat.handle("player", "Player", "Hallo", () => {});
  assert.equal(chatCalls, 0);
  release();
  await pending;
  const otherChat = new ChatService({
    db, provider: { async generateText() { chatCalls++; return response; } }, model: "chat",
    priceTableVersion: "v1", dailyBudgetMicrousd: 1_500, dailyTokenBudget: 1_500,
    inputUsdPerMillion: 1, outputUsdPerMillion: 2
  });
  await otherChat.handle("player", "Player", "Hallo", () => {});
  assert.equal(chatCalls, 1);
  db.close();
});

test("rejects zero usage and settlement errors conservatively", async () => {
  for (const bad of [{ ...response, inputTokens: 0 }, { ...response, outputTokens: 0 }]) {
    const db = new BotDatabase(":memory:");
    await assert.rejects(new BudgetGateway({ ledger: db, provider: { async generateText() { return bad; } }, pricing, limits }).call(request));
    await assert.rejects(new BudgetGateway({ ledger: db, provider, pricing, limits }).call(request), /budget/i);
    db.close();
  }
});

test("requires room for UTF-8 input and framing", async () => {
  const db = new BotDatabase(":memory:");
  const gateway = new BudgetGateway({ ledger: db, provider, pricing, limits: { ...limits, maxInputTokens: 1040 } });
  await assert.rejects(gateway.call({ ...request, userMessage: "é".repeat(4) }));
  db.close();
});
