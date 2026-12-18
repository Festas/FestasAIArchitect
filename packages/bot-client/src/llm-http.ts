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

export const MAX_REQUEST_IMAGES = 2;
export const MAX_IMAGE_BYTES = 600_000;
/** Conservative fixed input-token charge per image for budget reservations. */
export const IMAGE_INPUT_TOKENS = 1_290;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Number of valid images in the request; throws on any malformed, oversized or non-PNG image. */
export function validateImages(images: unknown): number {
  if (images === undefined) return 0;
  if (!Array.isArray(images) || images.length < 1 || images.length > MAX_REQUEST_IMAGES ||
      images.some(image => !image || typeof image !== "object" || image.mimeType !== "image/png" ||
        !(image.data instanceof Uint8Array) || image.data.length < PNG_SIGNATURE.length || image.data.length > MAX_IMAGE_BYTES ||
        PNG_SIGNATURE.some((byte, i) => image.data[i] !== byte) ||
        Object.keys(image).some(key => key !== "mimeType" && key !== "data"))) {
    throw new Error("Invalid request images");
  }
  return images.length;
}

/** Validates a text request; images are rejected unless the adapter explicitly supports them. */
export function validateTextRequest(request: LLMTextRequest, options: { images?: boolean } = {}): void {
  if (request?.images !== undefined) {
    if (options.images !== true) throw new Error("Invalid provider request");
    try { validateImages(request.images); } catch { throw new Error("Invalid provider request"); }
  }
  if (!request || typeof request.model !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(request.model) ||
      typeof request.systemPrompt !== "string" || typeof request.userMessage !== "string" ||
      Buffer.byteLength(request.systemPrompt, "utf8") + Buffer.byteLength(request.userMessage, "utf8") > 1_000_000 ||
      !Number.isSafeInteger(request.maxOutputTokens) || request.maxOutputTokens < 1 || request.maxOutputTokens > 100_000 ||
      !Number.isSafeInteger(request.timeoutMs) || request.timeoutMs < 1 || request.timeoutMs > 120_000 ||
      (request.grounding !== undefined && typeof request.grounding !== "boolean")) {
    throw new Error("Invalid provider request");
  }
}

export function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function tokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export class ProviderQuotaError extends Error {
  constructor(readonly scope: "daily" | "short", readonly retryAfterMs: number) {
    super("Provider quota exceeded");
  }
}

class ProviderServerError extends Error {
  readonly scope = "short";
  constructor(readonly retryAfterMs: number) {
    super("Provider request failed", { cause: "http-server" });
  }
}

function retryAfterMs(response: Response) {
  const header = response.headers.get("retry-after");
  const delay = header && /^\d+$/.test(header) ? Number(header) * 1000 : header ? Date.parse(header) - Date.now() : 0;
  return Number.isFinite(delay) ? Math.min(86_400_000, Math.max(0, delay)) : 0;
}

function quotaError(response: Response, body: unknown): ProviderQuotaError {
  const details = object(object(body)?.error)?.details;
  const daily = Array.isArray(details) && details.some(detail => {
    const record = object(detail);
    return record?.["@type"] === "type.googleapis.com/google.rpc.QuotaFailure" &&
      Array.isArray(record.violations) && record.violations.some(violation => {
        const quotaId = object(violation)?.quotaId;
        return typeof quotaId === "string" && /PerDay/i.test(quotaId);
      });
  });
  return new ProviderQuotaError(daily ? "daily" : "short", retryAfterMs(response));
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
        const rateLimited = response.status === 429;
        if (rateLimited && !response.body) throw quotaError(response, undefined);
        if (response.status >= 500) throw new ProviderServerError(retryAfterMs(response));
        if ((!rateLimited && !response.ok) || !response.body)
          throw new Error("Provider response failed", { cause: response.status === 400 ? "http-bad-request" : `http-${response.status >= 400 && response.status < 500 ? response.status : "client"}` });
        const byteLimit = rateLimited ? Math.min(options.maxResponseBytes, 16_384) : options.maxResponseBytes;
        const length = response.headers.get("content-length");
        if (length !== null && (!/^\d+$/.test(length) || Number(length) > byteLimit)) {
          if (rateLimited) throw quotaError(response, undefined);
          throw new Error("Provider response too large", { cause: "too-large" });
        }
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        try {
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            size += chunk.value.byteLength;
            if (size > byteLimit) throw new Error("Provider response too large", { cause: "too-large" });
            chunks.push(chunk.value);
          }
        } catch (error) {
          void reader.cancel().catch(() => {});
          if (rateLimited) throw quotaError(response, undefined);
          throw error;
        }
        let payload: unknown;
        try {
          payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size)));
        } catch (error) {
          if (rateLimited) throw quotaError(response, undefined);
          throw error;
        }
        if (rateLimited) throw quotaError(response, payload);
        return payload;
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(new Error("Provider timeout", { cause: "timeout" })); }, timeoutMs);
      })
    ]);
  } catch (error) {
    controller.abort();
    if (error instanceof ProviderQuotaError || error instanceof ProviderServerError) throw error;
    throw new Error("Provider request failed", { cause: failureCategory(error) ?? "network" });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Fixed failure category (never message text) carried in `Error.cause` through provider and gateway. */
export function failureCategory(error: unknown): string | undefined {
  const cause = error instanceof Error ? error.cause : undefined;
  return typeof cause === "string" && /^[a-z0-9-]{1,24}$/.test(cause) ? cause : undefined;
}
