import assert from "node:assert/strict";
import test from "node:test";
import { BotDatabase } from "./database.js";
import { postJson, ProviderQuotaError } from "./llm-http.js";

test("the founding attempt reservation cannot be reclaimed inside the cooldown", () => {
  const db = new BotDatabase(":memory:");
  try {
    assert.equal(db.reserveCharterSurvey("founding", 100, 1_200_100), true);
    assert.equal(db.reserveCharterSurvey("founding", 1_200_099, 2_400_099), false);
    assert.equal(db.reserveCharterSurvey("founding", 1_200_100, 2_400_100), true);
  } finally {
    db.close();
  }
});

test("429 classifies structured daily quotas without returning provider text", async () => {
  for (const [quotaId, scope] of [["RequestsPerDayPerProject", "daily"], ["RequestsPerMinutePerProject", "short"]]) {
    await assert.rejects(postJson("https://unused.invalid", {}, {}, 1_000, {
      maxResponseBytes: 16_384,
      fetch: async () => Response.json({
        error: {
          message: "do not log this",
          details: [{ "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaId }] }]
        }
      }, { status: 429, headers: { "Retry-After": "65" } })
    }), error => error instanceof ProviderQuotaError && error.scope === scope &&
      error.retryAfterMs === 65_000 && error.message === "Provider quota exceeded");
  }
});
