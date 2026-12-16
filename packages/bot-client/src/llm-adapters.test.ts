import { strict as assert } from "node:assert";
import { test } from "node:test";
import { OpenAIProvider } from "./openai-provider.js";
import { AnthropicProvider } from "./anthropic-provider.js";

const request = { model: "test-model", systemPrompt: "system", userMessage: "hello", maxOutputTokens: 10, timeoutMs: 1000 };

test("adapters send text-only requests and parse usage", async () => {
  for (const [Provider, payload] of [
    [OpenAIProvider, { choices: [{ finish_reason: "stop", message: { role: "assistant", content: "ok" } }], usage: { prompt_tokens: 4, completion_tokens: 2 } }],
    [AnthropicProvider, { stop_reason: "end_turn", content: [{ type: "text", text: "ok" }], usage: { input_tokens: 4, output_tokens: 2 } }]
  ] as const) {
    const fetcher: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      assert.equal(body.tools, undefined);
      assert.equal(init?.redirect, "error");
      return Response.json(payload);
    };
    assert.deepEqual(await new Provider("key", { fetch: fetcher }).generateText(request), { text: "ok", inputTokens: 4, outputTokens: 2 });
  }
});

test("adapters reject tool calls, bad usage, errors, and oversized streams", async () => {
  const cases: Array<[typeof OpenAIProvider | typeof AnthropicProvider, unknown]> = [
    [OpenAIProvider, { choices: [{ finish_reason: "tool_calls", message: { content: "ok", tool_calls: [{}] } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }],
    [OpenAIProvider, { choices: [{ finish_reason: "stop", message: { role: "assistant", content: "ok" } }], usage: { prompt_tokens: -1, completion_tokens: 1 } }],
    [OpenAIProvider, { choices: [{ finish_reason: "stop", message: { role: "assistant", content: "ok" } }], usage: { prompt_tokens: 1, completion_tokens: 1, completion_tokens_details: { reasoning_tokens: 2 } } }],
    [OpenAIProvider, { choices: [{ finish_reason: "stop", message: { role: "assistant", content: "ok" } }], usage: { prompt_tokens: 1, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 2 } } }],
    [AnthropicProvider, { stop_reason: "end_turn", content: [{ type: "tool_use" }], usage: { input_tokens: 1, output_tokens: 1 } }],
    [AnthropicProvider, { stop_reason: "end_turn", content: [{ type: "text", text: "ok" }], usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 1 } }]
  ];
  for (const [Provider, payload] of cases) {
    const adapter = new Provider("key", { fetch: async () => Response.json(payload) });
    await assert.rejects(adapter.generateText(request));
  }
  const oversized = new OpenAIProvider("key", { maxResponseBytes: 128, fetch: async () => new Response("x".repeat(129)) });
  await assert.rejects(oversized.generateText(request));
  const failure = new AnthropicProvider("key", { fetch: async () => new Response("sensitive", { status: 500 }) });
  await assert.rejects(failure.generateText(request), (error: Error) => !error.message.includes("sensitive"));
});

test("HTTP timeout is hard even if fetch or the response body ignores abort", async () => {
  const timeoutRequest = { ...request, timeoutMs: 20 };
  const hanging = new OpenAIProvider("key", { fetch: async () => new Promise<Response>(() => {}) });
  await assert.rejects(hanging.generateText(timeoutRequest));
  const body = new ReadableStream<Uint8Array>({ pull() { return new Promise<void>(() => {}); } });
  const hangingBody = new OpenAIProvider("key", { fetch: async () => new Response(body) });
  await assert.rejects(hangingBody.generateText(timeoutRequest));
});

test("stream byte limit applies before JSON parsing", async () => {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("{\"a\":\""));
      controller.enqueue(new TextEncoder().encode("x".repeat(200)));
      controller.close();
    }
  });
  const adapter = new AnthropicProvider("key", { maxResponseBytes: 128, fetch: async () => new Response(stream) });
  await assert.rejects(adapter.generateText(request));
});
