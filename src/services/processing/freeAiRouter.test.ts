import { afterEach, describe, expect, mock, test } from "bun:test";

const originalFetch = globalThis.fetch;
const originalEnv = {
  order: process.env["AI_PROVIDER_ORDER"],
  openrouter: process.env["OPENROUTER_API_KEY"],
  localUrl: process.env["LOCAL_AI_BASE_URL"],
  localModel: process.env["LOCAL_ANALYSIS_MODEL"],
  cloudflareToken: process.env["CLOUDFLARE_API_TOKEN"],
  cloudflareAccount: process.env["CLOUDFLARE_ACCOUNT_ID"],
  cloudflareFree: process.env["CLOUDFLARE_WORKERS_FREE_PLAN_ONLY"],
  groqKey: process.env["GROQ_API_KEY"],
  groqFree: process.env["GROQ_FREE_TIER_ONLY"],
  localTranscription: process.env["LOCAL_TRANSCRIPTION_BASE_URL"],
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
  for (const [key, value] of [
    ["CLOUDFLARE_API_TOKEN", originalEnv.cloudflareToken],
    ["CLOUDFLARE_ACCOUNT_ID", originalEnv.cloudflareAccount],
    ["CLOUDFLARE_WORKERS_FREE_PLAN_ONLY", originalEnv.cloudflareFree],
    ["GROQ_API_KEY", originalEnv.groqKey],
    ["GROQ_FREE_TIER_ONLY", originalEnv.groqFree],
    ["LOCAL_TRANSCRIPTION_BASE_URL", originalEnv.localTranscription],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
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


describe("Cloudflare Whisper WebVTT timestamps", () => {
  test("parses timed captions when the provider omits segment objects", async () => {
    delete process.env["GROQ_API_KEY"];
    delete process.env["GROQ_FREE_TIER_ONLY"];
    delete process.env["LOCAL_TRANSCRIPTION_BASE_URL"];
    process.env["CLOUDFLARE_API_TOKEN"] = "test-token";
    process.env["CLOUDFLARE_ACCOUNT_ID"] = "test-account";
    process.env["CLOUDFLARE_WORKERS_FREE_PLAN_ONLY"] = "true";
    globalThis.fetch = mock(async () => new Response(JSON.stringify({
      success: true,
      result: { vtt: "WEBVTT\n\n00:00:01.200 --> 00:00:02.500\nOlá mundo" },
    }), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;

    const { transcribeAudio, resetFreeProviderHealth } = await import("./freeAiRouter.server");
    resetFreeProviderHealth();
    const result = await transcribeAudio({ data: Buffer.from("audio").toString("base64"), format: "wav", languageHint: "por", prompt: "" });
    expect(result.segments).toEqual([{ start: 1.2, end: 2.5, text: "Olá mundo" }]);
  });
});
