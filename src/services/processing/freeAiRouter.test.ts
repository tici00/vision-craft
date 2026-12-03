import { afterEach, describe, expect, mock, test } from "bun:test";

const originalFetch = globalThis.fetch;
const originalEnv = {
  order: process.env["AI_PROVIDER_ORDER"],
  openrouter: process.env["OPENROUTER_API_KEY"],
  localUrl: process.env["LOCAL_AI_BASE_URL"],
  localModel: process.env["LOCAL_ANALYSIS_MODEL"],
};

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalEnv.order === undefined) delete process.env["AI_PROVIDER_ORDER"];
  else process.env["AI_PROVIDER_ORDER"] = originalEnv.order;
  if (originalEnv.openrouter === undefined) delete process.env["OPENROUTER_API_KEY"];
  else process.env["OPENROUTER_API_KEY"] = originalEnv.openrouter;
  if (originalEnv.localUrl === undefined) delete process.env["LOCAL_AI_BASE_URL"];
  else process.env["LOCAL_AI_BASE_URL"] = originalEnv.localUrl;
  if (originalEnv.localModel === undefined) delete process.env["LOCAL_ANALYSIS_MODEL"];
  else process.env["LOCAL_ANALYSIS_MODEL"] = originalEnv.localModel;
});

describe("free-only AI router", () => {
  test("falls back from a rate-limited OpenRouter free route to local inference", async () => {
    process.env["AI_PROVIDER_ORDER"] = "openrouter,local";
    process.env["OPENROUTER_API_KEY"] = "test-key";
    process.env["LOCAL_AI_BASE_URL"] = "http://ollama.test/v1";
    process.env["LOCAL_ANALYSIS_MODEL"] = "qwen2.5:7b-instruct";

    let openRouterCalls = 0;
    let localCalls = 0;
    globalThis.fetch = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("openrouter.ai")) {
        openRouterCalls += 1;
        const body = JSON.parse(String(init?.body)) as { model: string };
        expect(body.model).toBe("openrouter/free");
        return new Response(JSON.stringify({ error: { message: "rate limited" } }), { status: 429 });
      }
      localCalls += 1;
      const body = JSON.parse(String(init?.body)) as { model: string };
      expect(body.model).toBe("qwen2.5:7b-instruct");
      return new Response(JSON.stringify({ choices: [{ message: { content: "resposta local" } }] }), { status: 200 });
    }) as typeof fetch;

    const { chatText, resetFreeProviderHealth } = await import("./freeAiRouter.server");
    resetFreeProviderHealth();
    const answer = await chatText({ system: "system", parts: [{ type: "text", text: "hello" }] });

    expect(answer).toBe("resposta local");
    expect(openRouterCalls).toBe(1);
    expect(localCalls).toBe(1);
  });

  test("rejects paid model IDs before sending a cloud request", async () => {
    process.env["AI_PROVIDER_ORDER"] = "openrouter";
    process.env["OPENROUTER_API_KEY"] = "test-key";
    let calls = 0;
    globalThis.fetch = mock(async () => {
      calls += 1;
      return new Response("unexpected", { status: 200 });
    }) as typeof fetch;

    const { chatText, resetFreeProviderHealth } = await import("./freeAiRouter.server");
    resetFreeProviderHealth();
    await expect(chatText({
      model: "gpt-4o",
      system: "system",
      parts: [{ type: "text", text: "hello" }],
    })).rejects.toThrow("Modelo recusado");
    expect(calls).toBe(0);
  });
});
