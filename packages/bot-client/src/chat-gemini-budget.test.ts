import { strict as assert } from "node:assert";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import type { Bot } from "mineflayer";
import { startBotClient } from "./bot-runtime.js";
import type { BotConfig } from "./config.js";
import { ChatService } from "./chat-service.js";
import { BotDatabase } from "./database.js";

const config: BotConfig = {
  host: "localhost", port: 25565, username: "bot", auth: "offline", protocolVersion: "1.21.4",
  authCacheDir: ".", targetServer: "survival", joinServerCommand: "/server survival",
  switchDelayMs: 1000, switchCooldownMs: 1000, sqlitePath: ":memory:", geminiApiKey: "test-paid-key",
  geminiFreeApiKey: "test-free-key", geminiFreeModel: "gemini-2.5-flash", geminiPaidModel: "gemini-3.1-pro-preview",
  geminiFreeLimits: { rpm: 10, tpm: 10_000, rpd: 100 },
  geminiPaidLimits: { maxRequestsPerUtcDay: 0, maxTokensPerUtcDay: 0 },
  geminiModel: "gemini-2.5-flash", priceTableVersion: "v1",
  dailyBudgetMicrousd: 10000, dailyTokenBudget: 10000, inputUsdPerMillion: 1, outputUsdPerMillion: 2
};

test("runtime migrates the retired Gemini Flash alias to budgeted minimal thinking", { timeout: 2000 }, async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const original = globalThis.fetch;
  const bot = new EventEmitter() as EventEmitter & Record<string, unknown>;
  bot.username = "bot";
  bot.players = {};
  bot.quit = () => {};
  let replied!: (text: string) => void;
  const reply = new Promise<string>((resolve) => { replied = resolve; });
  bot.whisper = (_player: string, text: string) => replied(text);
  bot.chat = () => {};
  globalThis.fetch = async (url, init) => {
    assert.match(String(url), /\/gemini-3\.5-flash-lite:generateContent$/);
    const body = JSON.parse(String(init?.body)) as { generationConfig: { thinkingConfig: { thinkingLevel: string } } };
    assert.equal(body.generationConfig.thinkingConfig.thinkingLevel, "MINIMAL");
    return Response.json({
      candidates: [{ finishReason: "STOP", content: { parts: [{ text: "Hallo!" }] } }],
      usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 3, thoughtsTokenCount: 2, totalTokenCount: 25 }
    });
  };
  const stop = startBotClient(config, { createBot: () => bot as unknown as Bot });
  try {
    bot.emit("spawn");
    t.mock.timers.tick(config.switchDelayMs);
    bot.emit("messagestr", "Connected to survival", "system");
    bot.emit("whisper", "player", "Hallo");
    assert.equal(await reply, "Hallo!");
  } finally { await stop(); globalThis.fetch = original; }
});

test("runtime rejects unsupported Gemini models before connection", () => {
  let connected = false;
  assert.throws(() => startBotClient({ ...config, geminiFreeModel: "gemini-2.5-pro" }, {
    createBot: () => { connected = true; throw new Error("unexpected"); }
  }), /model/i);
  assert.equal(connected, false);
});

test("chat rejects provider output exceeding its reserved output-token cap", async () => {
  const db = new BotDatabase(":memory:");
  const chat = new ChatService({
    db, provider: { async generateText() { return { text: "too many", inputTokens: 1, outputTokens: 129 }; } },
    model: "test", priceTableVersion: "v1", dailyBudgetMicrousd: 10000,
    dailyTokenBudget: 10000, inputUsdPerMillion: 1, outputUsdPerMillion: 1
  });
  let reply = "";
  await chat.handle("player", "Player", "Hallo", (text) => { reply = text; });
  assert.notEqual(reply, "too many");
  assert.match(reply, /gerade nicht antworten/);
  db.close();
});
