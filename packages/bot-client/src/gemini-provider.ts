import type { LLMProvider, LLMTextRequest, LLMTextResponse } from "@festas/shared";
import { object, postJson, providerHttpOptions, tokenCount, validateTextRequest } from "./llm-http.js";

/** Tier-1 reasoning models used by the architect pool. They keep their default thinking; thoughts count as output. */
export const REASONING_MODELS = new Set([
  "gemini-4-hydrogen", "gemini-4-neon", "gemini-4-carbon", "gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.1-pro-preview"
]);

export class GeminiProvider implements LLMProvider {
  private readonly disableThinking: boolean;

  constructor(private readonly apiKey: string, options: { disableThinking?: boolean } = {}) {
    if (typeof apiKey !== "string" || !apiKey.trim() || apiKey.length > 4096 || /[\r\n]/.test(apiKey)) {
      throw new Error("Invalid Gemini provider key");
    }
    if (options.disableThinking !== undefined && typeof options.disableThinking !== "boolean") {
      throw new Error("Invalid Gemini provider options");
    }
    this.disableThinking = options.disableThinking === true;
  }

  supportsGatewayModel(model: string): boolean {
    return this.disableThinking && (REASONING_MODELS.has(model) ||
      ["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.5-flash-lite"].includes(model));
  }

  async generateText(request: LLMTextRequest): Promise<LLMTextResponse> {
    validateTextRequest(request);
    if (this.disableThinking && !this.supportsGatewayModel(request.model)) throw new Error("Unsupported Gemini model");
    const model = this.disableThinking && request.model === "gemini-2.5-flash" ? "gemini-3.5-flash-lite" : request.model;
    const minimalThinking = model === "gemini-3.5-flash-lite" || model === "gemini-3.1-flash-lite";
    const reasoning = REASONING_MODELS.has(model);
    const result = object(await postJson(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      { "x-goog-api-key": this.apiKey },
      {
        systemInstruction: { parts: [{ text: request.systemPrompt }] },
        contents: [{ role: "user", parts: [{ text: request.userMessage }] }],
        generationConfig: { maxOutputTokens: request.maxOutputTokens, temperature: 0.7,
          ...(request.responseFormat === "json" ? { responseMimeType: "application/json" } : {}),
          ...(this.disableThinking && !reasoning ? {
            thinkingConfig: minimalThinking ? { thinkingLevel: "MINIMAL" } : { thinkingBudget: 0 }
          } : {}) }
      },
      request.timeoutMs, providerHttpOptions({})
    ));
    const candidates = result?.candidates;
    const candidate = Array.isArray(candidates) && candidates.length === 1 ? object(candidates[0]) : undefined;
    const parts = object(candidate?.content)?.parts;
    const usage = object(result?.usageMetadata);
    const input = usage?.promptTokenCount;
    const output = usage?.candidatesTokenCount;
    const thoughts = usage?.thoughtsTokenCount ?? 0;
    const total = usage?.totalTokenCount;
    if (candidate?.finishReason !== "STOP" || !Array.isArray(parts) || parts.length < 1 ||
        !tokenCount(input) || !tokenCount(output) || !tokenCount(thoughts) || !tokenCount(total) ||
        (this.disableThinking && !minimalThinking && !reasoning && thoughts !== 0) ||
        !Number.isSafeInteger(input + output + thoughts) || total < input + output + thoughts ||
        (usage?.cachedContentTokenCount != null && (!tokenCount(usage.cachedContentTokenCount) || usage.cachedContentTokenCount > input)) ||
        (usage?.toolUsePromptTokenCount != null && usage.toolUsePromptTokenCount !== 0)) {
      throw new Error("Invalid Gemini response");
    }
    const texts: string[] = [];
    for (const part of parts) {
      const item = object(part);
      if (!item || typeof item.text !== "string" || item.thought === true ||
          item.functionCall != null || item.functionResponse != null || item.inlineData != null) {
        throw new Error("Invalid Gemini response");
      }
      texts.push(item.text);
    }
    const text = texts.join("").trim();
    if (!text) throw new Error("Invalid Gemini response");
    return { text, inputTokens: input, outputTokens: total - input };
  }
}
