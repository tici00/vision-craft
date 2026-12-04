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
  provider: "gemini" | "local";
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

function normalize(raw: string, frames: ExtractedVideoFrame[], provider: "gemini" | "local", model: string): VisualAnalysisResult {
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
  const providers: ("gemini" | "local")[] = [
    ...(process.env["GEMINI_API_KEY"] && process.env["GEMINI_FREE_TIER_ONLY"] === "true" ? ["gemini" as const] : []),
    ...(process.env["LOCAL_VISION_MODEL"] && (process.env["LOCAL_VISION_BASE_URL"] || process.env["LOCAL_AI_BASE_URL"]) ? ["local" as const] : []),
  ];
  const errors: string[] = [];
  for (const provider of providers) {
    try { return provider === "gemini" ? await analyzeWithGemini(frames, context) : await analyzeLocally(frames, context); }
    catch (error) {
      const normalized = error instanceof AiGatewayError ? error : new AiGatewayError(502, String(error), null, provider);
      errors.push(`${provider}: ${normalized.message}`);
    }
  }
  throw new AiGatewayError(503, `Todos os provedores gratuitos de análise visual estão indisponíveis. Este lote de frames permanece pendente; os lotes já salvos não serão repetidos. ${errors.join(" | ")}`);
}
