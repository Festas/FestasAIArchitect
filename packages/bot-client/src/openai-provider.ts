import type { LLMProvider, LLMTextRequest, LLMTextResponse } from "@festas/shared";
import { object, postJson, providerHttpOptions, tokenCount, validateTextRequest } from "./llm-http.js";
import type { ProviderHttpOptions } from "./llm-http.js";

/** Text-only Chat Completions adapter. No tools or automatic retries are enabled. */
export class OpenAIProvider implements LLMProvider {
  private readonly options: ReturnType<typeof providerHttpOptions>;

  constructor(private readonly apiKey: string, options: ProviderHttpOptions = {}) {
    if (typeof apiKey !== "string" || !apiKey.trim() || apiKey.length > 4096 || /[\r\n]/.test(apiKey)) throw new Error("Invalid provider key");
    this.options = providerHttpOptions(options);
  }

  async generateText(request: LLMTextRequest): Promise<LLMTextResponse> {
    validateTextRequest(request);
    const data = object(await postJson("https://api.openai.com/v1/chat/completions",
      { authorization: "Bearer " + this.apiKey },
      { model: request.model, messages: [{ role: "system", content: request.systemPrompt }, { role: "user", content: request.userMessage }],
        max_completion_tokens: request.maxOutputTokens, n: 1, stream: false },
      request.timeoutMs, this.options));
    const choices = data?.choices;
    const choice = Array.isArray(choices) && choices.length === 1 ? object(choices[0]) : undefined;
    const message = object(choice?.message);
    const usage = object(data?.usage);
    const outputDetails = usage?.completion_tokens_details == null ? undefined : object(usage.completion_tokens_details);
    const inputDetails = usage?.prompt_tokens_details == null ? undefined : object(usage.prompt_tokens_details);
    if (choice?.finish_reason !== "stop" || message?.role !== "assistant" ||
        typeof message.content !== "string" || !message.content.trim() ||
        message.tool_calls != null || message.function_call != null || message.refusal != null ||
        !tokenCount(usage?.prompt_tokens) || !tokenCount(usage?.completion_tokens) ||
        (usage.completion_tokens_details != null && !outputDetails) ||
        (usage.prompt_tokens_details != null && !inputDetails) ||
        (outputDetails?.reasoning_tokens != null && (!tokenCount(outputDetails.reasoning_tokens) || outputDetails.reasoning_tokens > usage.completion_tokens)) ||
        (inputDetails?.cached_tokens != null && (!tokenCount(inputDetails.cached_tokens) || inputDetails.cached_tokens > usage.prompt_tokens)) ||
        (outputDetails?.audio_tokens != null && outputDetails.audio_tokens !== 0) ||
        (inputDetails?.audio_tokens != null && inputDetails.audio_tokens !== 0)) {
      throw new Error("Invalid provider response");
    }
    return { text: message.content, inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens };
  }
}
