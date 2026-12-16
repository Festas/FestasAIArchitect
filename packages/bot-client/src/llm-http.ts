import type { LLMTextRequest } from "@festas/shared";

export interface ProviderHttpOptions {
  fetch?: typeof fetch;
  /** Maximum bytes of the complete provider JSON, not just its text. */
  maxResponseBytes?: number;
}

export function providerHttpOptions(options: ProviderHttpOptions): { fetch: typeof fetch; maxResponseBytes: number } {
  const maxResponseBytes = options.maxResponseBytes ?? 1_000_000;
  if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1 || maxResponseBytes > 1_000_000 ||
      (options.fetch !== undefined && typeof options.fetch !== "function")) throw new Error("Invalid provider options");
  return { fetch: options.fetch ?? globalThis.fetch, maxResponseBytes };
}

export function validateTextRequest(request: LLMTextRequest): void {
  if (!request || typeof request.model !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(request.model) ||
      typeof request.systemPrompt !== "string" || typeof request.userMessage !== "string" ||
      Buffer.byteLength(request.systemPrompt, "utf8") + Buffer.byteLength(request.userMessage, "utf8") > 1_000_000 ||
      !Number.isSafeInteger(request.maxOutputTokens) || request.maxOutputTokens < 1 || request.maxOutputTokens > 100_000 ||
      !Number.isSafeInteger(request.timeoutMs) || request.timeoutMs < 1 || request.timeoutMs > 120_000) {
    throw new Error("Invalid provider request");
  }
}

export function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function tokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export async function postJson(
  url: string, headers: Record<string, string>, body: unknown, timeoutMs: number,
  options: { fetch: typeof fetch; maxResponseBytes: number }
): Promise<unknown> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      (async () => {
        const response = await options.fetch(url, {
          method: "POST", headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify(body), signal: controller.signal, redirect: "error"
        });
        if (!response.ok || !response.body) throw new Error("Provider response failed");
        const length = response.headers.get("content-length");
        if (length !== null && (!/^\d+$/.test(length) || Number(length) > options.maxResponseBytes)) {
          throw new Error("Provider response too large");
        }
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        try {
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            size += chunk.value.byteLength;
            if (size > options.maxResponseBytes) throw new Error("Provider response too large");
            chunks.push(chunk.value);
          }
        } catch (error) {
          void reader.cancel().catch(() => {});
          throw error;
        }
        return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size))) as unknown;
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(new Error("Provider timeout")); }, timeoutMs);
      })
    ]);
  } catch {
    controller.abort();
    throw new Error("Provider request failed");
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
