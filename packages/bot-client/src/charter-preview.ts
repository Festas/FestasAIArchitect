import { createHash } from "node:crypto";
import { inventCharter } from "@festas/city-planner";
import { ArchitecturalCharterSchema } from "@festas/shared";
import type { BotConfig, ArchitectConfig } from "./config.js";
import type { BotDatabase } from "./database.js";
import type { GeminiProvider } from "./gemini-provider.js";
import type { CityArchitect } from "./architect-loop.js";
import { BudgetGateway } from "./llm-gateway.js";
import { ProviderQuotaError } from "./llm-http.js";

export function createCharterPreview(
  config: BotConfig, zone: ArchitectConfig, db: BotDatabase,
  architect: CityArchitect, provider: GeminiProvider, intervalMs: number
) {
  const scope = createHash("sha256").update(JSON.stringify([zone.world, zone.zone])).digest("hex").slice(0, 40);
  const key = `charter-v1:${scope}`;
  const cooldown = `charter-next:${scope}`;
  const load = () => {
    const saved = db.getArchitectMeta(key);
    return saved === undefined ? undefined : ArchitecturalCharterSchema.parse(JSON.parse(saved));
  };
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
      maxInputTokens: 4_096, maxInputBytes: 3_000, maxOutputTokens: 1_500, maxResponseBytes: 8_192, maxTimeoutMs: 15_000
    }
  });
  return {
    summary() {
      const charter = load();
      return charter && `${charter.name} (PIONEER_CAMP). ${charter.identity} ${charter.siteRationale}`;
    },
    async step(x: number, z: number) {
      if (load()) return;
      const now = Date.now();
      if (!db.reserveCharterSurvey(cooldown, now, now + intervalMs)) return;
      if (load()) return;
      const survey = await architect.surveyFoundingSite(x, z);
      try {
        const charter = await inventCharter(survey, config.geminiModel, request => gateway.call(request));
        db.setArchitectMeta(key, JSON.stringify(charter));
        console.info("Architect founding charter persisted");
      } catch (error) {
        if (!(error instanceof ProviderQuotaError)) throw error;
        const backoff = Math.max(intervalMs, error.retryAfterMs, error.scope === "daily" ? 86_400_000 : 60_000);
        db.setArchitectMeta(cooldown, String(Date.now() + backoff));
        console.warn(`Architect founding deferred: ${error.scope} provider quota`);
      }
    }
  };
}
