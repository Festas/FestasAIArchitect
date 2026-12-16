import type { LLMProvider, LLMTextRequest, LLMTextResponse } from "@festas/shared";
import { object, postJson, providerHttpOptions, tokenCount, validateTextRequest } from "./llm-http.js";
import type { ProviderHttpOptions } from "./llm-http.js";

/** Text-only Messages adapter. No tools or automatic retries are enabled. */
export class AnthropicProvider implements LLMProvider {
  private readonly options: ReturnType<typeof providerHttpOptions>;

  constructor(private readonly apiKey: string, options: ProviderHttpOptions = {}) {
    if (typeof apiKey !== "string" || !apiKey.trim() || apiKey.length > 4096 || /[\r\n]/.test(apiKey)) throw new Error("Invalid provider key");
    this.options = providerHttpOptions(options);
  }

  async generateText(request: LLMTextRequest): Promise<LLMTextResponse> {
    validateTextRequest(request);
    const data = object(await postJson("https://api.anthropic.com/v1/messages",
      { "x-api-key": this.apiKey, "anthropic-version": "2023-06-01" },
      { model: request.model, system: request.systemPrompt, messages: [{ role: "user", content: request.userMessage }],
        max_tokens: request.maxOutputTokens, stream: false },
      request.timeoutMs, this.options));
    const usage = object(data?.usage);
    if (data?.stop_reason !== "end_turn" || !Array.isArray(data.content) || data.content.length !== 1 ||
        !tokenCount(usage?.input_tokens) || !tokenCount(usage?.output_tokens) ||
        (usage.cache_creation_input_tokens != null && usage.cache_creation_input_tokens !== 0) ||
        (usage.cache_read_input_tokens != null && usage.cache_read_input_tokens !== 0)) {
      throw new Error("Invalid provider response");
    }
    const block = object(data.content[0]);
    if (block?.type !== "text" || typeof block.text !== "string" || !block.text.trim()) {
      throw new Error("Invalid provider response");
    }
    return { text: block.text, inputTokens: usage.input_tokens, outputTokens: usage.output_tokens };
  }
}
