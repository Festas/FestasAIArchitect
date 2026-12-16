import type { LLMProvider, LLMTextRequest } from "@festas/shared";
import type { BotConfig } from "./config.js";
import type { BotDatabase } from "./database.js";
import { BudgetGateway } from "./llm-gateway.js";
import { ProviderQuotaError } from "./llm-http.js";

const quotaKey = "gemini-quota-until";
const nextKey = "planner-next-call";

export function quotaLimited(db: BotDatabase, provider: LLMProvider): LLMProvider {
  return {
    async generateText(request) {
      const remaining = Number(db.getArchitectMeta(quotaKey) ?? 0) - Date.now();
      if (remaining > 0) throw new ProviderQuotaError("short", remaining);
      try {
        return await provider.generateText(request);
      } catch (error) {
        if (error instanceof ProviderQuotaError) {
          const wait = Math.max(error.retryAfterMs, error.scope === "daily" ? 86_400_000 : 60_000);
          db.setArchitectMeta(quotaKey, String(Math.max(Date.now() + wait, Number(db.getArchitectMeta(quotaKey) ?? 0))));
          console.warn(`Architect deferred: ${error.scope} provider quota`);
        }
        throw error;
      }
    }
  };
}

export function plannerProvider(config: BotConfig, db: BotDatabase, provider: LLMProvider, intervalMs: number) {
  const gateway = new BudgetGateway({
    ledger: db,
    provider,
    pricing: {
      provider: "gemini", model: config.geminiModel, version: config.priceTableVersion,
      inputMicrousdPerMillionTokens: Math.ceil(config.inputUsdPerMillion * 1_000_000),
      outputMicrousdPerMillionTokens: Math.ceil(config.outputUsdPerMillion * 1_000_000)
    },
    limits: {
      dailyBudgetMicrousd: config.dailyBudgetMicrousd, dailyTokenBudget: config.dailyTokenBudget,
      maxInputTokens: 7_200, maxInputBytes: 6_000, maxOutputTokens: 1_500, maxResponseBytes: 8_192, maxTimeoutMs: 15_000
    }
  });
  return {
    ready: () => [quotaKey, nextKey].every(key => Number(db.getArchitectMeta(key) ?? 0) <= Date.now()),
    async call(request: LLMTextRequest) {
      const now = Date.now();
      if (!db.reserveCharterSurvey(nextKey, now, now + intervalMs)) throw new Error("Planner interval active");
      return gateway.call({ ...request, responseFormat: "json" });
    }
  };
}
