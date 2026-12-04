import { getSharedProviderHealth, recordSharedProviderFailure, recordSharedProviderSuccess } from "./providerHealth.server";
/**
 * Capability-specific visual routing. Gemini is opt-in only when the owner
 * confirms a Google AI Studio free-tier project without billing; local vision
 * remains the zero-API-cost fallback. Every call is a small, resumable batch.
 */
import { parseJsonResponse, AiGatewayError } from "./freeAiRouter.server";
import type { ExtractedVideoFrame } from "@/services/worker/workerClient.server";

export interface PersistableVisualEvent {
  startSeconds: number;
  endSeconds: number;
  kind: "scene_change" | "screen_activity" | "on_screen_text" | "game_event" | "other";
  description: string;
  intensity: number | null;
}
export interface VisualAnalysisResult {
  provider: "gemini" | "cloudflare" | "local";
  model: string;
  framesAnalyzed: number;
  analyzedAt: string;
  visualEvents: PersistableVisualEvent[];
  sceneChanges: number[];
}

type VisualContext = { description: string | null; mainActivity: string | null; contentTypes: string[] };
type ParsedVisual = { visualEvents?: unknown[]; sceneChanges?: unknown[] };

function localConfig(): { baseUrl: string; model: string; apiKey: string | null } {
  const baseUrl = (process.env["LOCAL_VISION_BASE_URL"] ?? process.env["LOCAL_AI_BASE_URL"] ?? "").replace(/\/$/, "");
  const model = process.env["LOCAL_VISION_MODEL"]?.trim() ?? "";
  if (!baseUrl || !model) throw new AiGatewayError(503, "Análise visual indisponível: configure Gemini Free Tier explicitamente confirmado ou LOCAL_VISION_BASE_URL + LOCAL_VISION_MODEL.", null, "local-vision");
  return { baseUrl, model, apiKey: process.env["LOCAL_AI_API_KEY"] ?? null };
}

function promptFor(frames: ExtractedVideoFrame[], context: VisualContext): string {
  return [
    "Analise visualmente estes frames de um vídeo, na ordem apresentada.",
    "Identifique eventos visuais concretos relevantes para selecionar bons cortes curtos.",
    "Considere mudanças de cena, atividade na tela, textos legíveis, eventos de jogo e reações visuais.",
    "Não invente acontecimentos que não estejam visíveis. Se a evidência for incerta, omita o evento.",
    "Retorne somente JSON válido no formato: {\"visualEvents\":[{\"startSeconds\":0,\"endSeconds\":2,\"kind\":\"game_event\",\"description\":\"descrição objetiva\",\"intensity\":0.0}],\"sceneChanges\":[0]}.",
    "kind deve ser scene_change, screen_activity, on_screen_text, game_event ou other. intensity deve variar de 0 a 1 ou ser null.",
    `Contexto do vídeo: ${context.description ?? "não informado"}; atividade: ${context.mainActivity ?? "não informada"}; tipos: ${context.contentTypes.join(", ") || "não informados"}.`,
    "Timestamps dos frames:",
    ...frames.map((frame, index) => `Imagem ${index + 1}: ${frame.timestampSeconds.toFixed(2)}s`),
    "Os tempos dos eventos devem usar segundos da linha do tempo original do vídeo.",
  ].join("\n");
}

function normalize(raw: string, frames: ExtractedVideoFrame[], provider: "gemini" | "cloudflare" | "local", model: string): VisualAnalysisResult {
  const parsed = parseJsonResponse<ParsedVisual>(raw);
  const visualEvents = (Array.isArray(parsed.visualEvents) ? parsed.visualEvents : []).map((event) => {
    const item = event as Record<string, unknown>;
    const startSeconds = Number(item.startSeconds), endSeconds = Number(item.endSeconds);
    const kinds = ["scene_change", "screen_activity", "on_screen_text", "game_event", "other"];
    const kind = String(item.kind ?? "other");
    if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || startSeconds < 0 || endSeconds < startSeconds || !kinds.includes(kind)) return null;
    const intensityValue = item.intensity == null ? null : Number(item.intensity);
    return { startSeconds, endSeconds, kind: kind as PersistableVisualEvent["kind"], description: String(item.description ?? "").slice(0, 500), intensity: intensityValue != null && Number.isFinite(intensityValue) ? Math.max(0, Math.min(1, intensityValue)) : null };
  }).filter((event): event is PersistableVisualEvent => event !== null).slice(0, 100);
  const sceneChanges = (Array.isArray(parsed.sceneChanges) ? parsed.sceneChanges : []).map(Number).filter((value) => Number.isFinite(value) && value >= 0).slice(0, 100);
  return { provider, model, framesAnalyzed: frames.length, analyzedAt: new Date().toISOString(), visualEvents, sceneChanges };
}

async function analyzeWithGemini(frames: ExtractedVideoFrame[], context: VisualContext): Promise<VisualAnalysisResult> {
  const key = process.env["GEMINI_API_KEY"];
  if (!key || process.env["GEMINI_FREE_TIER_ONLY"] !== "true") throw new AiGatewayError(503, "Gemini Vision desativado: confirme projeto AI Studio no nível gratuito e sem faturamento.", null, "gemini");
  const parts: Record<string, unknown>[] = [{ text: promptFor(frames, context) }];
  for (const frame of frames) parts.push({ inlineData: { mimeType: frame.mimeType, data: frame.data } });
  const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent?key=" + encodeURIComponent(key), {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig: { temperature: 0, responseMimeType: "application/json", maxOutputTokens: 2500 } }),
    signal: AbortSignal.timeout(180_000),
  });
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 300);
    throw new AiGatewayError(response.status, `Falha no Gemini Vision: ${detail || response.statusText}`, null, "gemini");
  }
  const payload = await response.json() as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  const raw = payload.candidates?.[0]?.content?.parts?.map((part) => part.text ?? "").join("\n") ?? "";
  if (!raw.trim()) throw new AiGatewayError(502, "Gemini Vision retornou resposta vazia.", null, "gemini");
  return normalize(raw, frames, "gemini", "gemini-3.1-flash-lite");
}

async function analyzeWithCloudflare(frames: ExtractedVideoFrame[], context: VisualContext): Promise<VisualAnalysisResult> {
  const token = process.env["CLOUDFLARE_API_TOKEN"];
  const accountId = process.env["CLOUDFLARE_ACCOUNT_ID"];
  if (!token || !accountId || process.env["CLOUDFLARE_WORKERS_FREE_PLAN_ONLY"] !== "true") {
    throw new AiGatewayError(503, "Cloudflare Vision desativado: exige conta Workers Free confirmada, sem plano pago ou créditos pré-pagos.", null, "cloudflare");
  }
  const visualEvents: PersistableVisualEvent[] = [];
  const sceneChanges: number[] = [];
  for (const frame of frames) {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/@cf/moondream/moondream3.1-9B-A2B`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        image: `data:${frame.mimeType};base64,${frame.data}`,
        task: "query",
        question: `Descreva objetivamente o que está acontecendo neste frame de vídeo em português. Contexto: ${context.description ?? "não informado"}; atividade: ${context.mainActivity ?? "não informada"}. Identifique apenas elementos e ações realmente visíveis, sem inferir acontecimentos fora do frame.`,
      }),
      signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).slice(0, 300);
      throw new AiGatewayError(response.status, `Falha no Cloudflare Vision: ${detail || response.statusText}`, null, "cloudflare");
    }
    const envelope = await response.json() as { success?: boolean; result?: { response?: string; description?: string }; errors?: { message?: string }[] };
    const description = envelope.result?.response ?? envelope.result?.description ?? "";
    if (!description.trim()) throw new AiGatewayError(502, "Cloudflare Moondream retornou uma descrição vazia.", null, "cloudflare");
    visualEvents.push({
      startSeconds: frame.timestampSeconds,
      endSeconds: frame.timestampSeconds,
      kind: "other",
      description: description.slice(0, 500),
      intensity: null,
    });
  }
  return { provider: "cloudflare", model: "@cf/moondream/moondream3.1-9B-A2B", framesAnalyzed: frames.length, analyzedAt: new Date().toISOString(), visualEvents, sceneChanges };
}

async function analyzeLocally(frames: ExtractedVideoFrame[], context: VisualContext): Promise<VisualAnalysisResult> {
  const config = localConfig();
  const imageParts = frames.map((frame) => ({ type: "image_url", image_url: { url: `data:${frame.mimeType};base64,${frame.data}` } }));
  const response = await fetch(`${config.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}) },
    body: JSON.stringify({ model: config.model, temperature: 0, max_tokens: 2500, messages: [{ role: "user", content: [{ type: "text", text: promptFor(frames, context) }, ...imageParts] }] }),
    signal: AbortSignal.timeout(180_000),
  });
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 300);
    throw new AiGatewayError(response.status, `Falha no modelo visual local: ${detail || response.statusText}`, null, "local-vision");
  }
  const payload = await response.json() as { choices?: { message?: { content?: string | Array<{ text?: string }> } }[] };
  const content = payload.choices?.[0]?.message?.content;
  const raw = typeof content === "string" ? content : Array.isArray(content) ? content.map((part) => part.text ?? "").join("\n") : "";
  if (!raw.trim()) throw new AiGatewayError(502, "O modelo visual local retornou resposta vazia.", null, "local-vision");
  return normalize(raw, frames, "local", config.model);
}

export async function analyzeVideoFrames(frames: ExtractedVideoFrame[], context: VisualContext): Promise<VisualAnalysisResult> {
  if (!frames.length) throw new AiGatewayError(400, "Nenhum frame disponível para análise visual.");
  const providers: ("gemini" | "cloudflare" | "local")[] = [
    ...(process.env["GEMINI_API_KEY"] && process.env["GEMINI_FREE_TIER_ONLY"] === "true" ? ["gemini" as const] : []),
    ...(process.env["CLOUDFLARE_API_TOKEN"] && process.env["CLOUDFLARE_ACCOUNT_ID"] && process.env["CLOUDFLARE_WORKERS_FREE_PLAN_ONLY"] === "true" ? ["cloudflare" as const] : []),
    ...(process.env["LOCAL_VISION_MODEL"] && (process.env["LOCAL_VISION_BASE_URL"] || process.env["LOCAL_AI_BASE_URL"]) ? ["local" as const] : []),
  ];
  const errors: string[] = [];
  const health = await Promise.all(providers.map(async (provider) => ({
    provider,
    state: await getSharedProviderHealth("vision", provider),
  })));
  const eligible = health.filter(({ state }) => state.cooldownUntil <= Date.now());
  const candidates = eligible.length ? eligible : health;
  for (const { provider, state } of candidates) {
    if (state.cooldownUntil > Date.now()) continue;
    try {
      const result = provider === "gemini" ? await analyzeWithGemini(frames, context) : provider === "cloudflare" ? await analyzeWithCloudflare(frames, context) : await analyzeLocally(frames, context);
      await recordSharedProviderSuccess("vision", provider);
      return result;
    } catch (error) {
      const normalized = error instanceof AiGatewayError ? error : new AiGatewayError(502, String(error), null, provider);
      const cooldownMs = normalized.status === 429 ? 60_000 : normalized.status === 401 || normalized.status === 403 ? 5 * 60_000 : normalized.status >= 500 || normalized.status === 408 ? 30_000 : 15_000;
      await recordSharedProviderFailure("vision", provider, cooldownMs, normalized.message);
      errors.push(`${provider}: ${normalized.message}`);
    }
  }
  const retryValues = await Promise.all(providers.map(async (provider) => (await getSharedProviderHealth("vision", provider)).cooldownUntil));
  const nextRetry = Math.min(...retryValues.filter((value) => value > Date.now()));
  const waitSeconds = Number.isFinite(nextRetry) ? Math.max(1, Math.ceil((nextRetry - Date.now()) / 1000)) : 60;
  throw new AiGatewayError(503, `Todos os provedores gratuitos de análise visual estão indisponíveis. Este lote de frames permanece pendente; os lotes já salvos não serão repetidos. Nova tentativa em aproximadamente ${waitSeconds}s. ${errors.join(" | ")}`);
}
