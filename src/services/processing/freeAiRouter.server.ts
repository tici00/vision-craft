import { getSharedProviderHealth, recordSharedProviderFailure, recordSharedProviderSuccess } from "./providerHealth.server";
/**
 * Free-only AI routing for Vision Craft.
 *
 * Cloud text inference is restricted to OpenRouter's zero-priced free router.
 * Local inference is optional and never incurs an API charge.
 * Only explicitly verified free-tier routes and optional local inference are registered.
 */
export type AiProviderName = "openrouter" | "gemini" | "nvidia" | "cloudflare" | "local";
type TranscriptionProviderName = "groq" | "cloudflare" | "local";

export class AiGatewayError extends Error {
  status: number;
  code: string | null;
  providerType: string | null;

  constructor(status: number, message: string, code: string | null = null, providerType: string | null = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.providerType = providerType;
    this.name = "AiGatewayError";
  }
}

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "input_audio"; input_audio: { data: string; format: string } };

export interface ChatRequest {
  /** Only free model IDs are accepted. Defaults to OpenRouter's free-only router. */
  model?: string;
  system: string;
  parts: ContentPart[];
  maxOutputTokens?: number;
}

type ProviderState = { failures: number; cooldownUntil: number };
const providerState = new Map<AiProviderName, ProviderState>();
const OPENROUTER_URL = "https://openrouter.ai/api/v1";
const LOCAL_BASE_URL = (process.env["LOCAL_AI_BASE_URL"] ?? "http://127.0.0.1:11434/v1").replace(/\/$/, "");
const LOCAL_TRANSCRIPTION_URL = (process.env["LOCAL_TRANSCRIPTION_BASE_URL"] ?? "").replace(/\/$/, "");
const GEMINI_MODEL = "gemini-3.1-flash-lite";
const GROQ_MODEL = "whisper-large-v3-turbo";
const NVIDIA_MODEL = "meta/llama-3.2-3b-instruct"; // catalog lists this model as a Free Endpoint
const transcriptionProviderState = new Map<TranscriptionProviderName, ProviderState>();
const DEFAULT_FREE_MODEL = "openrouter/free";
const FREE_MODEL_PATTERN = /:free$/i;

function stateFor(provider: AiProviderName): ProviderState {
  let state = providerState.get(provider);
  if (!state) {
    state = { failures: 0, cooldownUntil: 0 };
    providerState.set(provider, state);
  }
  return state;
}

function isProviderConfigured(provider: AiProviderName): boolean {
  if (provider === "openrouter") return Boolean(process.env["OPENROUTER_API_KEY"]);
  if (provider === "gemini") return Boolean(process.env["GEMINI_API_KEY"] && process.env["GEMINI_FREE_TIER_ONLY"] === "true");
  if (provider === "nvidia") return Boolean(process.env["NVIDIA_API_KEY"] && process.env["NVIDIA_NIM_FREE_ENDPOINT_ONLY"] === "true");
  if (provider === "cloudflare") return Boolean(process.env["CLOUDFLARE_API_TOKEN"] && process.env["CLOUDFLARE_ACCOUNT_ID"] && process.env["CLOUDFLARE_WORKERS_FREE_PLAN_ONLY"] === "true");
  return Boolean(process.env["LOCAL_AI_BASE_URL"] || process.env["LOCAL_ANALYSIS_MODEL"]);
}

function orderedProviders(): AiProviderName[] {
  const requested = (process.env["AI_PROVIDER_ORDER"] ?? "gemini,nvidia,cloudflare,openrouter,local")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter((value): value is AiProviderName => value === "openrouter" || value === "gemini" || value === "nvidia" || value === "cloudflare" || value === "local");
  return [...new Set(requested)].filter(isProviderConfigured);
}

function cooldownMs(status: number): number {
  if (status === 429) return 60_000;
  if (status === 401 || status === 403) return 5 * 60_000;
  if (status >= 500 || status === 408) return 30_000;
  return 15_000;
}

function recordFailure(provider: AiProviderName, status: number): void {
  const state = stateFor(provider);
  state.failures += 1;
  state.cooldownUntil = Date.now() + cooldownMs(status) * Math.min(state.failures, 5);
}

function recordSuccess(provider: AiProviderName): void {
  providerState.set(provider, { failures: 0, cooldownUntil: 0 });
}

function freeModel(requested?: string): string {
  const model = requested?.trim() || process.env["OPENROUTER_FREE_MODEL"] || DEFAULT_FREE_MODEL;
  // This guard is intentional: a paid model ID must never reach the API.
  if (model !== DEFAULT_FREE_MODEL && !FREE_MODEL_PATTERN.test(model)) {
    throw new AiGatewayError(400, "Modelo recusado: o Vision Craft aceita apenas openrouter/free ou modelos cujo identificador termina em :free.");
  }
  return model;
}

async function responseError(response: Response, provider: string): Promise<AiGatewayError> {
  const body = await response.text().catch(() => "");
  let message = body.slice(0, 400);
  let code: string | null = null;
  try {
    const payload = JSON.parse(body) as { error?: { message?: string; code?: string | number } };
    message = payload.error?.message ?? message;
    code = payload.error?.code == null ? null : String(payload.error.code);
  } catch {
    // Keep the bounded raw response for diagnostics.
  }
  return new AiGatewayError(response.status, `Falha no provedor gratuito ${provider}: ${message}`, code, provider);
}

async function openRouterChat(request: ChatRequest): Promise<string> {
  const key = process.env["OPENROUTER_API_KEY"];
  if (!key) throw new AiGatewayError(503, "OPENROUTER_API_KEY não configurada.", null, "openrouter");
  const text = request.parts
    .filter((part): part is Extract<ContentPart, { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("\n");
  if (!text.trim()) throw new AiGatewayError(400, "A análise não contém texto para enviar.", null, "openrouter");

  const response = await fetch(`${OPENROUTER_URL}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      "HTTP-Referer": process.env["APP_URL"] ?? "https://github.com/tici00/vision-craft",
      "X-Title": "Vision Craft",
    },
    body: JSON.stringify({
      model: freeModel(request.model),
      messages: [
        { role: "system", content: request.system },
        { role: "user", content: text },
      ],
      ...(request.maxOutputTokens ? { max_tokens: request.maxOutputTokens } : {}),
    }),
  });
  if (!response.ok) throw await responseError(response, "openrouter");
  const payload = (await response.json()) as { choices?: { message?: { content?: string | null } }[] };
  const content = payload.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new AiGatewayError(502, "O provedor gratuito retornou uma resposta vazia.", null, "openrouter");
  }
  return content;
}

async function geminiChat(request: ChatRequest): Promise<string> {
  const key = process.env["GEMINI_API_KEY"];
  if (!key || process.env["GEMINI_FREE_TIER_ONLY"] !== "true") {
    throw new AiGatewayError(503, "Gemini desativado: habilite apenas após confirmar que o projeto Google AI Studio permanece no nível gratuito e sem faturamento.", null, "gemini");
  }
  const text = request.parts.filter((part): part is Extract<ContentPart, { type: "text" }> => part.type === "text").map((part) => part.text).join("\n");
  if (!text.trim()) throw new AiGatewayError(400, "A análise não contém texto para enviar.", null, "gemini");
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(key)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: request.system }] },
      contents: [{ role: "user", parts: [{ text }] }],
      generationConfig: { temperature: 0, ...(request.maxOutputTokens ? { maxOutputTokens: request.maxOutputTokens } : {}) },
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw await responseError(response, "gemini");
  const payload = await response.json() as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  const content = payload.candidates?.[0]?.content?.parts?.map((part) => part.text ?? "").join("\n");
  if (!content?.trim()) throw new AiGatewayError(502, "Gemini retornou uma resposta vazia.", null, "gemini");
  return content;
}

async function nvidiaChat(request: ChatRequest): Promise<string> {
  const key = process.env["NVIDIA_API_KEY"];
  if (!key || process.env["NVIDIA_NIM_FREE_ENDPOINT_ONLY"] !== "true") throw new AiGatewayError(503, "NVIDIA NIM desativado: habilite somente para endpoints marcados como Free Endpoint no catálogo.", null, "nvidia");
  const text = request.parts.filter((part): part is Extract<ContentPart, { type: "text" }> => part.type === "text").map((part) => part.text).join("\n");
  if (!text.trim()) throw new AiGatewayError(400, "A análise não contém texto para enviar.", null, "nvidia");
  const response = await fetch("https://integrate.api.nvidia.com/v1/chat/completions", {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: NVIDIA_MODEL, messages: [{ role: "system", content: request.system }, { role: "user", content: text }], temperature: 0, max_tokens: request.maxOutputTokens ?? 2048 }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw await responseError(response, "nvidia");
  const payload = await response.json() as { choices?: { message?: { content?: string } }[] };
  const content = payload.choices?.[0]?.message?.content;
  if (!content?.trim()) throw new AiGatewayError(502, "NVIDIA NIM retornou resposta vazia.", null, "nvidia");
  return content;
}

async function cloudflareChat(request: ChatRequest): Promise<string> {
  const token = process.env["CLOUDFLARE_API_TOKEN"];
  const accountId = process.env["CLOUDFLARE_ACCOUNT_ID"];
  if (!token || !accountId || process.env["CLOUDFLARE_WORKERS_FREE_PLAN_ONLY"] !== "true") throw new AiGatewayError(503, "Cloudflare Text desativado: exige conta Workers Free confirmada, sem plano pago ou créditos pré-pagos.", null, "cloudflare");
  const text = request.parts.filter((part): part is Extract<ContentPart, { type: "text" }> => part.type === "text").map((part) => part.text).join("\n");
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/v1/chat/completions`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "@cf/meta/llama-3.2-3b-instruct", messages: [{ role: "system", content: request.system }, { role: "user", content: text }], temperature: 0, ...(request.maxOutputTokens ? { max_tokens: request.maxOutputTokens } : {}) }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw await responseError(response, "cloudflare");
  const payload = await response.json() as { choices?: { message?: { content?: string } }[] };
  const content = payload.choices?.[0]?.message?.content;
  if (!content?.trim()) throw new AiGatewayError(502, "Cloudflare Workers AI retornou resposta vazia.", null, "cloudflare");
  return content;
}

async function localChat(request: ChatRequest): Promise<string> {
  // A cloud model ID is never forwarded to the local server.
  const model = process.env["LOCAL_ANALYSIS_MODEL"] ?? "qwen2.5:7b-instruct";
  const response = await fetch(`${LOCAL_BASE_URL}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(process.env["LOCAL_AI_API_KEY"] ? { Authorization: `Bearer ${process.env["LOCAL_AI_API_KEY"]}` } : {}),
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: request.system },
        { role: "user", content: request.parts
          .filter((part): part is Extract<ContentPart, { type: "text" }> => part.type === "text")
          .map((part) => part.text).join("\n") },
      ],
      ...(request.maxOutputTokens ? { max_tokens: request.maxOutputTokens } : {}),
    }),
  });
  if (!response.ok) throw await responseError(response, "local");
  const payload = (await response.json()) as { choices?: { message?: { content?: string | null } }[] };
  const content = payload.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new AiGatewayError(502, "O modelo local retornou uma resposta vazia.", null, "local");
  }
  return content;
}

async function runChatWithFallback(request: ChatRequest): Promise<string> {
  const providers = orderedProviders();
  if (!providers.length) {
    throw new AiGatewayError(503, "Nenhum provedor gratuito de análise está configurado. Configure OpenRouter free, Gemini Free Tier, NVIDIA NIM Free Endpoint explicitamente confirmado ou um servidor local Ollama compatível.");
  }

  const health = new Map<AiProviderName, ProviderState>();
  await Promise.all(providers.map(async (provider) => health.set(provider, await getSharedProviderHealth("text", provider))));
  const available = providers.filter((provider) => (health.get(provider)?.cooldownUntil ?? 0) <= Date.now());
  const candidates = available.length ? available : providers;
  const errors: string[] = [];

  for (const provider of candidates) {
    const providerHealth = health.get(provider) ?? { failures: 0, cooldownUntil: 0 };
    if (providerHealth.cooldownUntil > Date.now()) continue;
    try {
      const result = provider === "openrouter" ? await openRouterChat(request) : provider === "gemini" ? await geminiChat(request) : provider === "nvidia" ? await nvidiaChat(request) : provider === "cloudflare" ? await cloudflareChat(request) : await localChat(request);
      await recordSharedProviderSuccess("text", provider);
      return result;
    } catch (error) {
      const normalized = error instanceof AiGatewayError
        ? error
        : new AiGatewayError(502, error instanceof Error ? error.message : String(error), null, provider);
      health.set(provider, await recordSharedProviderFailure("text", provider, cooldownMs(normalized.status), normalized.message));
      errors.push(`${provider}: ${normalized.message}`);
    }
  }

  const nextRetry = Math.min(...providers.map((provider) => health.get(provider)?.cooldownUntil ?? 0).filter((until) => until > Date.now()));
  const waitSeconds = Number.isFinite(nextRetry) ? Math.max(1, Math.ceil((nextRetry - Date.now()) / 1000)) : 60;
  throw new AiGatewayError(503, `Todos os provedores gratuitos estão indisponíveis. O Vision Craft não recorrerá a APIs pagas. Tente novamente em aproximadamente ${waitSeconds}s. ${errors.join(" | ")}`);
}

export async function chatText(request: ChatRequest): Promise<string> {
  return runChatWithFallback(request);
}

export function parseJsonResponse<T>(raw: string): T {
  const withoutFences = raw.replace(/^\s*```(?:json)?/i, "").replace(/```\s*$/, "").trim();
  const start = withoutFences.search(/[\[{]/);
  if (start === -1) throw new AiGatewayError(502, "A IA gratuita não retornou dados estruturados.");
  const opening = withoutFences[start];
  const closing = opening === "[" ? "]" : "}";
  const end = withoutFences.lastIndexOf(closing);
  try {
    return JSON.parse(withoutFences.slice(start, end === -1 ? undefined : end + 1)) as T;
  } catch {
    throw new AiGatewayError(502, "Não foi possível interpretar a resposta estruturada da IA gratuita.");
  }
}

export async function chatJson<T>(request: ChatRequest): Promise<T> {
  return parseJsonResponse<T>(await chatText(request));
}

function mimeType(format: string): string {
  switch (format.toLowerCase()) {
    case "wav": return "audio/wav";
    case "m4a": return "audio/mp4";
    case "ogg": return "audio/ogg";
    case "webm": return "audio/webm";
    case "flac": return "audio/flac";
    default: return "audio/mpeg";
  }
}

/**
 * Timestamped transcription uses independent free-tier endpoints, then local
 * Whisper. Cloud providers are opt-in because the account billing tier cannot
 * be inspected by this server. The explicit flags are a fail-closed guard.
 */
function transcriptionStateFor(provider: TranscriptionProviderName): ProviderState {
  let state = transcriptionProviderState.get(provider);
  if (!state) { state = { failures: 0, cooldownUntil: 0 }; transcriptionProviderState.set(provider, state); }
  return state;
}

async function groqTranscribe(params: { data: string; format: string; languageHint: string | null; prompt: string }): Promise<{ language: string | null; segments: { start: number; end: number; text: string }[] }> {
  const key = process.env["GROQ_API_KEY"];
  if (!key || process.env["GROQ_FREE_TIER_ONLY"] !== "true") throw new AiGatewayError(503, "Groq desativado: confirme no painel que a conta está no nível gratuito, sem faturamento ou cobrança automática.", null, "groq");
  const bytes = Buffer.from(params.data, "base64");
  if (bytes.byteLength > 25 * 1024 * 1024) throw new AiGatewayError(413, "Trecho excede o limite de 25 MB documentado para o nível gratuito do Groq.", null, "groq");
  const form = new FormData();
  form.append("file", new Blob([bytes], { type: mimeType(params.format) }), `vision-craft.${params.format}`);
  form.append("model", GROQ_MODEL);
  form.append("response_format", "verbose_json");
  form.append("timestamp_granularities[]", "segment");
  form.append("temperature", "0");
  if (params.languageHint) form.append("language", params.languageHint);
  if (params.prompt) form.append("prompt", params.prompt.slice(0, 900));
  const response = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST", headers: { Authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw await responseError(response, "groq");
  const payload = await response.json() as { language?: string; segments?: { start?: number; end?: number; text?: string }[] };
  const segments = (payload.segments ?? []).map((segment) => ({ start: Number(segment.start ?? 0), end: Number(segment.end ?? 0), text: (segment.text ?? "").trim() }))
    .filter((segment) => Number.isFinite(segment.start) && Number.isFinite(segment.end) && segment.end > segment.start && segment.text);
  if (!segments.length) throw new AiGatewayError(502, "Groq não retornou segmentos com timestamps.", null, "groq");
  return { language: payload.language?.trim() || params.languageHint || null, segments };
}

async function cloudflareTranscribe(params: { data: string; format: string; languageHint: string | null; prompt: string }): Promise<{ language: string | null; segments: { start: number; end: number; text: string }[] }> {
  const token = process.env["CLOUDFLARE_API_TOKEN"];
  const accountId = process.env["CLOUDFLARE_ACCOUNT_ID"];
  if (!token || !accountId || process.env["CLOUDFLARE_WORKERS_FREE_PLAN_ONLY"] !== "true") {
    throw new AiGatewayError(503, "Cloudflare Workers AI desativado: exige conta Workers Free confirmada, sem Workers Paid ou cobrança por créditos.", null, "cloudflare");
  }
  const bytes = Buffer.from(params.data, "base64");
  if (bytes.byteLength > 25 * 1024 * 1024) throw new AiGatewayError(413, "Trecho excede 25 MB; divida o áudio antes de usar Cloudflare Workers AI.", null, "cloudflare");
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/@cf/openai/whisper-large-v3-turbo`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ audio: Array.from(bytes), task: "transcribe", ...(params.languageHint ? { language: params.languageHint } : {}), ...(params.prompt ? { initial_prompt: params.prompt.slice(0, 900) } : {}) }),
    signal: AbortSignal.timeout(180_000),
  });
  if (!response.ok) throw await responseError(response, "cloudflare");
  const envelope = await response.json() as { success?: boolean; result?: { text?: string; segments?: { start?: number; end?: number; text?: string }[]; vtt?: string; transcription_info?: { text?: string } }; errors?: { message?: string }[] };
  const result = envelope.result ?? {};
  let segments = (result.segments ?? []).map((segment) => ({ start: Number(segment.start ?? 0), end: Number(segment.end ?? 0), text: (segment.text ?? "").trim() }))
    .filter((segment) => Number.isFinite(segment.start) && Number.isFinite(segment.end) && segment.end > segment.start && segment.text);
  if (!segments.length && result.vtt) {
    const timestamp = /(\d{2}):(\d{2}):(\d{2})[.,](\d{3})\s+-->\s+(\d{2}):(\d{2}):(\d{2})[.,](\d{3})/g;
    const toSeconds = (h: string, m: string, s: string, ms: string) => Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000;
    const blocks = result.vtt.split(/\n\s*\n/);
    for (const block of blocks) {
      const match = timestamp.exec(block);
      if (!match) continue;
      const text = block.slice(match.index + match[0].length).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      if (text) segments.push({ start: toSeconds(match[1],match[2],match[3],match[4]), end: toSeconds(match[5],match[6],match[7],match[8]), text });
      timestamp.lastIndex = 0;
    }
  }
  if (!segments.length) throw new AiGatewayError(502, "Cloudflare Whisper não retornou segmentos com timestamps.", null, "cloudflare");
  return { language: params.languageHint, segments };
}

async function localTranscribe(params: { data: string; format: string; languageHint: string | null; prompt: string }): Promise<{ language: string | null; segments: { start: number; end: number; text: string }[] }> {
  if (!LOCAL_TRANSCRIPTION_URL) throw new AiGatewayError(503, "Whisper local não configurado.", null, "local");
  const form = new FormData();
  const bytes = Buffer.from(params.data, "base64");
  form.append("file", new Blob([bytes], { type: mimeType(params.format) }), `vision-craft.${params.format}`);
  form.append("model", process.env["LOCAL_TRANSCRIPTION_MODEL"] ?? "whisper-1");
  form.append("response_format", "verbose_json");
  form.append("timestamp_granularities[]", "segment");
  form.append("temperature", "0");
  if (params.languageHint) form.append("language", params.languageHint);
  if (params.prompt) form.append("prompt", params.prompt);
  const response = await fetch(`${LOCAL_TRANSCRIPTION_URL}/audio/transcriptions`, {
    method: "POST", headers: process.env["LOCAL_AI_API_KEY"] ? { Authorization: `Bearer ${process.env["LOCAL_AI_API_KEY"]}` } : {}, body: form,
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw await responseError(response, "local");
  const payload = await response.json() as { language?: string; segments?: { start?: number; end?: number; text?: string }[] };
  const segments = (payload.segments ?? []).map((segment) => ({ start: Number(segment.start ?? 0), end: Number(segment.end ?? 0), text: (segment.text ?? "").trim() }))
    .filter((segment) => Number.isFinite(segment.start) && Number.isFinite(segment.end) && segment.end > segment.start && segment.text);
  if (!segments.length) throw new AiGatewayError(502, "Whisper local não retornou segmentos com timestamps.", null, "local");
  return { language: payload.language?.trim() || params.languageHint || null, segments };
}

export async function transcribeAudio(params: {
  data: string; format: string; languageHint: string | null; prompt: string;
}): Promise<{ language: string | null; segments: { start: number; end: number; text: string }[] }> {
  const providers: TranscriptionProviderName[] = [
    ...(process.env["GROQ_API_KEY"] && process.env["GROQ_FREE_TIER_ONLY"] === "true" ? ["groq" as const] : []),
    ...(process.env["CLOUDFLARE_API_TOKEN"] && process.env["CLOUDFLARE_ACCOUNT_ID"] && process.env["CLOUDFLARE_WORKERS_FREE_PLAN_ONLY"] === "true" ? ["cloudflare" as const] : []),
    ...(LOCAL_TRANSCRIPTION_URL ? ["local" as const] : []),
  ];
  if (!providers.length) throw new AiGatewayError(503, "Transcrição gratuita indisponível. Configure Groq, Cloudflare Workers AI Free (sem plano pago) ou Whisper local.");
  const errors: string[] = [];
  for (const provider of providers) {
    const state = await getSharedProviderHealth("transcription", provider);
    if (state.cooldownUntil > Date.now()) continue;
    try {
      const result = provider === "groq" ? await groqTranscribe(params) : provider === "cloudflare" ? await cloudflareTranscribe(params) : await localTranscribe(params);
      await recordSharedProviderSuccess("transcription", provider);
      return result;
    } catch (error) {
      const normalized = error instanceof AiGatewayError ? error : new AiGatewayError(502, String(error), null, provider);
      await recordSharedProviderFailure("transcription", provider, cooldownMs(normalized.status), normalized.message);
      errors.push(`${provider}: ${normalized.message}`);
    }
  }
  const healthStates = await Promise.all(providers.map((provider) => getSharedProviderHealth("transcription", provider)));
  const retryAt = Math.min(...healthStates.map((state) => state.cooldownUntil).filter((value) => value > Date.now()));
  const wait = Number.isFinite(retryAt) ? Math.max(1, Math.ceil((retryAt - Date.now()) / 1000)) : 60;
  throw new AiGatewayError(503, `Todos os provedores gratuitos de transcrição estão indisponíveis. O trecho atual permanece pendente e será retomado sem repetir os trechos concluídos. Nova tentativa em aproximadamente ${wait}s. ${errors.join(" | ")}`);
}



export function getActiveAiProvider(): AiProviderName {
  return orderedProviders()[0] ?? "local";
}

/** Test-only reset hook for deterministic provider fallback tests. */
export function resetFreeProviderHealth(): void {
  providerState.clear();
  transcriptionProviderState.clear();
}
