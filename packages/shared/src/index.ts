export * from "./paper-bridge.js";
export * from "./build-bridge.js";
export * from "./atlas-bridge.js";
export * from "./world-bridge.js";
export * from "./redis-bridge.js";
export * from "./blueprints.js";
export * from "./executor.js";
export * from "./architectural-charter.js";

export interface LLMTextRequest {
  model: string;
  systemPrompt: string;
  userMessage: string;
  maxOutputTokens: number;
  timeoutMs: number;
  responseFormat?: "json";
  /** Opt-in Gemini "Grounding with Google Search". Never enables function calling. */
  grounding?: boolean;
  /** Optional PNG inputs (at most 2, each at most 600 KB); only multimodal Gemini adapters accept them. */
  images?: LLMImage[];
}

export interface LLMImage {
  mimeType: "image/png";
  data: Uint8Array;
}

export interface LLMTextResponse {
  text: string;
  inputTokens: number;
  outputTokens: number;
  /** Untrusted grounding source titles (at most 5, length-bounded plain strings). */
  sources?: string[];
}

export interface LLMProvider {
  generateText(request: LLMTextRequest): Promise<LLMTextResponse>;
}
