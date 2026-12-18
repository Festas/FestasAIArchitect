import type { LLMProvider, LLMTextRequest, LLMTextResponse } from "@festas/shared";
import { object, postJson, providerHttpOptions, tokenCount, validateTextRequest } from "./llm-http.js";

/** Tier-1 reasoning models used by the architect pool. They keep their default thinking; thoughts count as output. */
export const REASONING_MODELS = new Set([
  "gemini-4-hydrogen", "gemini-4-neon", "gemini-4-carbon", "gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.1-pro-preview"
]);

const sourceText = (value: unknown) => typeof value === "string"
  ? value.replace(/https?:\/\/\S*/gi, "").replace(/[^\p{L}\p{N} .,:;'()&+-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 80) : "";

/** Up to five plain source titles from grounding metadata; URIs and everything else are dropped. */
function groundingSources(metadata: unknown): string[] {
  const chunks = object(metadata)?.groundingChunks;
  const sources: string[] = [];
  if (!Array.isArray(chunks)) return sources;
  for (const chunk of chunks.slice(0, 20)) {
    const title = sourceText(object(object(chunk)?.web)?.title);
    if (title && !sources.includes(title)) sources.push(title);
    if (sources.length === 5) break;
  }
  return sources;
}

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
    validateTextRequest(request, { images: true });
    if (this.disableThinking && !this.supportsGatewayModel(request.model)) throw new Error("Unsupported Gemini model", { cause: "unsupported-model" });
    const model = this.disableThinking && request.model === "gemini-2.5-flash" ? "gemini-3.5-flash-lite" : request.model;
    const minimalThinking = model === "gemini-3.5-flash-lite" || model === "gemini-3.1-flash-lite";
    const reasoning = REASONING_MODELS.has(model);
    const grounding = request.grounding === true;
    const result = object(await postJson(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      { "x-goog-api-key": this.apiKey },
      {
        systemInstruction: { parts: [{ text: request.systemPrompt }] },
        // Images follow the text as inline PNG parts; responses with inline data stay rejected below.
        contents: [{ role: "user", parts: [{ text: request.userMessage },
          ...(request.images ?? []).map(image => ({
            inlineData: { mimeType: "image/png", data: Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength).toString("base64") }
          }))] }],
        // Search grounding is the only tool ever offered; JSON mode is not combinable with tools on lite models.
        ...(grounding ? { tools: [{ google_search: {} }] } : {}),
        generationConfig: { maxOutputTokens: request.maxOutputTokens, temperature: 0.7,
          ...(request.responseFormat === "json" && !grounding ? { responseMimeType: "application/json" } : {}),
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
    const toolUse = usage?.toolUsePromptTokenCount ?? 0;
    if (candidate?.finishReason !== "STOP" || !Array.isArray(parts) || parts.length < 1 ||
        !tokenCount(input) || !tokenCount(output) || !tokenCount(thoughts) || !tokenCount(total) ||
        (this.disableThinking && !minimalThinking && !reasoning && thoughts !== 0) ||
        !tokenCount(toolUse) || (!grounding && toolUse !== 0) ||
        !Number.isSafeInteger(input + toolUse + output + thoughts) || total < input + toolUse + output + thoughts ||
        (usage?.cachedContentTokenCount != null && (!tokenCount(usage.cachedContentTokenCount) || usage.cachedContentTokenCount > input))) {
      const reason = candidate?.finishReason;
      throw new Error("Invalid Gemini response", { cause: reason === "MAX_TOKENS" ? "max-tokens"
        : typeof reason === "string" && reason !== "STOP" ? "blocked" : !Array.isArray(parts) || parts.length < 1 ? "no-parts" : "usage" });
    }
    const texts: string[] = [];
    for (const part of parts) {
      const item = object(part);
      if (!item || typeof item.text !== "string" || item.thought === true ||
          item.functionCall != null || item.functionResponse != null || item.inlineData != null ||
          item.executableCode != null || item.codeExecutionResult != null) {
        throw new Error("Invalid Gemini response", { cause: item?.thought === true ? "thought-part" : "bad-part" });
      }
      texts.push(item.text);
    }
    const text = texts.join("").trim();
    if (!text) throw new Error("Invalid Gemini response", { cause: "empty" });
    // Search results fed back to the model are billed as input.
    const inputTokens = input + toolUse;
    if (!grounding) return { text, inputTokens, outputTokens: total - inputTokens };
    const sources = groundingSources(candidate?.groundingMetadata);
    return { text, inputTokens, outputTokens: total - inputTokens, ...(sources.length ? { sources } : {}) };
  }
}
