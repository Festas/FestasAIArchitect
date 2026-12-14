import type { LLMProvider, LLMTextRequest, LLMTextResponse } from "@festas/shared";

interface GeminiResponse {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
}

export class GeminiProvider implements LLMProvider {
  constructor(private readonly apiKey: string) {
    if (!apiKey) throw new Error("GEMINI_API_KEY is required to initialize the Gemini provider");
  }

  async generateText(request: LLMTextRequest): Promise<LLMTextResponse> {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(request.model)}:generateContent`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": this.apiKey
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: request.systemPrompt }] },
          contents: [{ role: "user", parts: [{ text: request.userMessage }] }],
          generationConfig: { maxOutputTokens: request.maxOutputTokens, temperature: 0.7 }
        }),
        signal: AbortSignal.timeout(request.timeoutMs)
      }
    );
    if (!response.ok) throw new Error(`Gemini request failed with status ${response.status}`);
    const result = await response.json() as GeminiResponse;
    const text = result.candidates?.[0]?.content?.parts?.map((part) => part.text ?? "").join("").trim();
    const inputTokens = result.usageMetadata?.promptTokenCount;
    const outputTokens = result.usageMetadata?.candidatesTokenCount;
    if (!text || !Number.isSafeInteger(inputTokens) || !Number.isSafeInteger(outputTokens)) {
      throw new Error("Gemini response omitted text or usage metadata");
    }
    return { text, inputTokens: inputTokens!, outputTokens: outputTokens! };
  }
}
