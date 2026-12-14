export interface LLMTextRequest {
  model: string;
  systemPrompt: string;
  userMessage: string;
  maxOutputTokens: number;
  timeoutMs: number;
}

export interface LLMTextResponse {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

export interface LLMProvider {
  generateText(request: LLMTextRequest): Promise<LLMTextResponse>;
}
