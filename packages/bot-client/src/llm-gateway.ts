import type { LLMProvider, LLMTextRequest, LLMTextResponse } from "@festas/shared";
import { QuotaDeferredError } from "@festas/world-brain";
import type { BudgetLimits, UsageReservation } from "./database.js";
import { GeminiProvider } from "./gemini-provider.js";
import { failureCategory, IMAGE_INPUT_TOKENS, MAX_REQUEST_IMAGES, ProviderQuotaError, validateImages } from "./llm-http.js";

/** v1: prices are integer micro-USD per million tokens, configured for this exact provider/model. */
export interface GatewayPricing {
  provider: string;
  model: string;
  version: string;
  inputMicrousdPerMillionTokens: number;
  outputMicrousdPerMillionTokens: number;
}

export interface GatewayLimits extends BudgetLimits {
  maxInputTokens: number;
  maxInputBytes: number;
  maxOutputTokens: number;
  maxResponseBytes: number;
  maxTimeoutMs: number;
}

/** The ledger must atomically reserve against the shared UTC-day budget, as BotDatabase does. */
export interface GatewayLedger {
  reserveUsage(provider: string, model: string, version: string, cost: number, tokens: number, limits: BudgetLimits, now?: Date): UsageReservation | undefined;
  settleUsage(id: string, cost: number, tokens: number): boolean;
  markUsageUnknown(id: string): void;
}

export interface BudgetGatewayOptions {
  ledger: GatewayLedger;
  provider: LLMProvider;
  pricing: GatewayPricing;
  limits: GatewayLimits;
}

const isPositiveInt = (value: number, max = Number.MAX_SAFE_INTEGER): boolean =>
  Number.isSafeInteger(value) && value > 0 && value <= max;
const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const validName = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(value);

function cost(input: number, output: number, pricing: GatewayPricing): number {
  const total = BigInt(input) * BigInt(pricing.inputMicrousdPerMillionTokens) +
    BigInt(output) * BigInt(pricing.outputMicrousdPerMillionTokens);
  const rounded = (total + 999_999n) / 1_000_000n;
  if (rounded > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Invalid gateway cost");
  return Number(rounded);
}

/**
 * Isolated text gateway (optionally with bounded PNG inputs, never tools or media output). Reserves the configured maximum input tokens, not a token estimate.
 * The request must fit its UTF-8 bytes plus a 1024-token framing allowance. This allowance is
 * not a provider guarantee; deployment requires a verified bound for the selected model.
 * Injected providers must themselves enforce their billed output cap, including reasoning tokens.
 * A provider that exceeds it is rejected and leaves the reservation unknown.
 * Byte and token limits apply to the text; each optional PNG image (at most 2, each ≤600 KB)
 * reserves an additional fixed IMAGE_INPUT_TOKENS of input on top of maxInputTokens.
 * Returned text remains untrusted and must never be executed directly.
 */
export class BudgetGateway {
  private readonly pricing: GatewayPricing;
  private readonly limits: GatewayLimits;
  private readonly ledger: GatewayLedger;
  private readonly provider: LLMProvider;

  constructor(options: BudgetGatewayOptions) {
    const p = options.pricing;
    const l = options.limits;
    if (!p || !l || !options.ledger || !options.provider ||
        !validName(p.provider) || !validName(p.model) || !validName(p.version) ||
        (p.version === "free-tier-v1" && p.provider === "gemini"
          ? p.inputMicrousdPerMillionTokens !== 0 || p.outputMicrousdPerMillionTokens !== 0
          : !isPositiveInt(p.inputMicrousdPerMillionTokens) || !isPositiveInt(p.outputMicrousdPerMillionTokens)) ||
        !isPositiveInt(l.dailyBudgetMicrousd) || !isPositiveInt(l.dailyTokenBudget) ||
        !isPositiveInt(l.maxInputTokens, 1_000_000) || !isPositiveInt(l.maxInputBytes, 1_000_000) ||
        !isPositiveInt(l.maxOutputTokens, 100_000) || !isPositiveInt(l.maxResponseBytes, 1_000_000) ||
        !isPositiveInt(l.maxTimeoutMs, 120_000)) throw new Error("Invalid gateway configuration");
    cost(l.maxInputTokens + MAX_REQUEST_IMAGES * IMAGE_INPUT_TOKENS, l.maxOutputTokens, p);
    this.pricing = { ...p };
    this.limits = { ...l };
    this.ledger = options.ledger;
    this.provider = options.provider;
  }

  async call(request: LLMTextRequest): Promise<LLMTextResponse> {
    const l = this.limits;
    const p = this.pricing;
    if (!request || request.model !== p.model || typeof request.systemPrompt !== "string" ||
        typeof request.userMessage !== "string" ||
        Buffer.byteLength(request.systemPrompt, "utf8") + Buffer.byteLength(request.userMessage, "utf8") > l.maxInputBytes ||
        Buffer.byteLength(request.systemPrompt, "utf8") + Buffer.byteLength(request.userMessage, "utf8") +
          Buffer.byteLength(request.model, "utf8") + 1024 > l.maxInputTokens ||
        !isPositiveInt(request.maxOutputTokens, l.maxOutputTokens) ||
        !isPositiveInt(request.timeoutMs, l.maxTimeoutMs) ||
        (request.grounding !== undefined && typeof request.grounding !== "boolean")) throw new Error("Invalid gateway request");
    let imageCount: number;
    try { imageCount = validateImages(request.images); } catch { throw new Error("Invalid gateway request"); }
    if (this.provider instanceof GeminiProvider && !this.provider.supportsGatewayModel(request.model)) {
      throw new Error("Gemini reasoning is not supported by this gateway");
    }
    const safeRequest = { model: request.model, systemPrompt: request.systemPrompt, userMessage: request.userMessage,
      maxOutputTokens: request.maxOutputTokens, timeoutMs: request.timeoutMs, responseFormat: request.responseFormat,
      ...(request.grounding === true ? { grounding: true } : {}),
      ...(imageCount ? { images: request.images!.map(image => ({ mimeType: image.mimeType, data: Uint8Array.from(image.data) })) } : {}) };
    const maxInput = l.maxInputTokens + imageCount * IMAGE_INPUT_TOKENS;
    const reservedTokens = maxInput + safeRequest.maxOutputTokens;
    const reservedCost = cost(maxInput, safeRequest.maxOutputTokens, p);
    let reservation: UsageReservation | undefined;
    try {
      reservation = this.ledger.reserveUsage(p.provider, p.model, p.version, reservedCost, reservedTokens, {
        dailyBudgetMicrousd: l.dailyBudgetMicrousd, dailyTokenBudget: l.dailyTokenBudget
      });
    } catch {
      throw new Error("Budget ledger unavailable", { cause: "ledger" });
    }
    if (!reservation) throw new Error("Budget exhausted", { cause: "budget" });
    const id = reservation.id;
    try {
      if (typeof id !== "string" || !id || reservation.reservedMicrousd !== reservedCost ||
          reservation.reservedTokens !== reservedTokens) throw new Error("Invalid reservation");
      let timer: ReturnType<typeof setTimeout> | undefined;
      let result: LLMTextResponse;
      try {
        result = await Promise.race([
          Promise.resolve().then(() => this.provider.generateText(safeRequest)),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Timeout")), safeRequest.timeoutMs); })
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
      if (!result || typeof result.text !== "string" || !result.text.trim() ||
          Buffer.byteLength(result.text, "utf8") > l.maxResponseBytes ||
          !isCount(result.inputTokens) || !isCount(result.outputTokens) ||
          result.inputTokens === 0 || result.outputTokens === 0 ||
          result.inputTokens > maxInput || result.outputTokens > safeRequest.maxOutputTokens ||
          (result.sources !== undefined && (!safeRequest.grounding || !Array.isArray(result.sources) || result.sources.length > 5 ||
            result.sources.some(source => typeof source !== "string" || source.length > 200)))) {
        throw new Error("Invalid provider response", { cause: "gateway-limits" });
      }
      const actual = cost(result.inputTokens, result.outputTokens, p);
      if (actual > reservedCost || !this.ledger.settleUsage(id, actual, result.inputTokens + result.outputTokens)) {
        throw new Error("Settlement failed", { cause: "settlement" });
      }
      return { text: result.text, inputTokens: result.inputTokens, outputTokens: result.outputTokens,
        ...(result.sources?.length ? { sources: [...result.sources] } : {}) };
    } catch (error) {
      if (error instanceof QuotaDeferredError) {
        if (!this.ledger.settleUsage(id, 0, 0)) throw new Error("Quota release failed", { cause: "settlement" });
        throw error;
      }
      if (typeof id === "string" && id) {
        try { this.ledger.markUsageUnknown(id); } catch { /* An unsettled reservation remains charged. */ }
      }
      if (error instanceof ProviderQuotaError) throw error;
      throw new Error("Gateway call failed", { cause: failureCategory(error) ?? (error instanceof Error && error.message === "Timeout" ? "timeout" : "error") });
    }
  }
}
