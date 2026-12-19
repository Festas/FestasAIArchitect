import assert from "node:assert/strict";
import test from "node:test";
import { GeminiQuotaRouter, QUOTA_RESET_MARGIN_MS } from "@festas/world-brain";
import { quotaLimited, releaseLegacyDailyBlocks } from "./architect-provider.js";
import { BotDatabase } from "./database.js";
import { ProviderQuotaError } from "./llm-http.js";

const request = { model: "m", systemPrompt: "s", userMessage: "u", maxOutputTokens: 10, timeoutMs: 100 };
const DAY = 86_400_000;
const failing = { async generateText(): Promise<never> { throw new ProviderQuotaError("daily", 0); } };

function route(db: BotDatabase) {
  return new GeminiQuotaRouter({
    freeProvider: failing, freeModel: "flash", paidModel: "pro", freeLimits: { rpm: 10, tpm: 250_000, rpd: 1_000 },
    paidLimits: { maxRequestsPerUtcDay: 0, maxTokensPerUtcDay: 0 },
    store: { get: key => db.getArchitectMeta(key), set: (key, value) => db.setArchitectMeta(key, value) }
  });
}

test("a daily provider quota pauses the free tier until the next Pacific midnight, then lets one call through", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 19, 12) });
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  let calls = 0;
  const provider = quotaLimited(db, { async generateText() { calls++; throw new ProviderQuotaError("daily", 0); } });
  await assert.rejects(provider.generateText(request), ProviderQuotaError);
  const refill = Date.UTC(2026, 11, 20, 8) + QUOTA_RESET_MARGIN_MS;
  assert.equal(Number(db.getArchitectMeta("gemini-quota-until")), refill);
  t.mock.timers.tick(refill - Date.now() - 1);
  await assert.rejects(provider.generateText(request), /deferred/i);
  assert.equal(calls, 1);
  t.mock.timers.tick(1);
  await assert.rejects(provider.generateText(request), ProviderQuotaError);
  assert.equal(calls, 2);
});

test("blocks stored as 24 hours from the failing call are cut back to the refill once at start", async t => {
  const failedAt = Date.UTC(2026, 11, 19, 2, 24);
  t.mock.timers.enable({ apis: ["Date"], now: failedAt });
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  const router = route(db);
  await assert.rejects(router.generateText(request), ProviderQuotaError);
  // What an older release stored: both the router's and the provider's block last a full day.
  const stored = JSON.parse(db.getArchitectMeta("gemini-router-v1")!);
  stored.free.blockedUntil = failedAt + DAY;
  db.setArchitectMeta("gemini-router-v1", JSON.stringify(stored));
  db.setArchitectMeta("gemini-quota-until", String(failedAt + DAY));
  t.mock.timers.tick(Date.UTC(2026, 11, 19, 12, 51) - failedAt);
  assert.equal(router.nextReadyAt(), failedAt + DAY);

  assert.equal(releaseLegacyDailyBlocks(db, router), true);
  assert.equal(Number(db.getArchitectMeta("gemini-quota-until")), Date.UTC(2026, 11, 19, 8) + QUOTA_RESET_MARGIN_MS);
  assert.ok(router.nextReadyAt() <= Date.now());

  // Once only: a block written by the current release is left alone.
  const until = Date.UTC(2026, 11, 20, 8) + QUOTA_RESET_MARGIN_MS;
  db.setArchitectMeta("gemini-quota-until", String(until));
  assert.equal(releaseLegacyDailyBlocks(db, router), false);
  assert.equal(Number(db.getArchitectMeta("gemini-quota-until")), until);
});

test("a first start without any block only records that the legacy blocks were looked at", t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 19, 12) });
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  assert.equal(releaseLegacyDailyBlocks(db, route(db)), false);
  assert.notEqual(db.getArchitectMeta("gemini-quota-reset-v1"), undefined);
});
