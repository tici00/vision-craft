/**
 * Real, local-only visual analysis.
 *
 * This module never calls OpenRouter or any metered cloud endpoint. It requires
 * an explicitly configured vision-capable local model and fails closed otherwise.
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
  provider: "local";
  model: string;
  framesAnalyzed: number;
  analyzedAt: string;
  visualEvents: PersistableVisualEvent[];
  sceneChanges: number[];
}

function visionConfig(): { baseUrl: string; model: string; apiKey: string | null } {
  const baseUrl = (process.env["LOCAL_VISION_BASE_URL"] ?? process.env["LOCAL_AI_BASE_URL"] ?? "").replace(/\/$/, "");
  const model = process.env["LOCAL_VISION_MODEL"]?.trim() ?? "";
  if (!baseUrl || !model) {
    throw new AiGatewayError(
      503,
      "Análise visual gratuita indisponível: configure LOCAL_VISION_BASE_URL e LOCAL_VISION_MODEL com um servidor local e um modelo que aceite imagens. Nenhuma API paga será chamada.",
    );
  }
  return { baseUrl, model, apiKey: process.env["LOCAL_AI_API_KEY"] ?? null };
}

export async function analyzeVideoFrames(
  frames: ExtractedVideoFrame[],
  context: { description: string | null; mainActivity: string | null; contentTypes: string[] },
): Promise<VisualAnalysisResult> {
  if (!frames.length) throw new AiGatewayError(400, "Nenhum frame disponível para análise visual.");
  const config = visionConfig();
  const imageParts = frames.map((frame) => ({
    type: "image_url",
    image_url: { url: `data:${frame.mimeType};base64,${frame.data}` },
  }));
  const timestamps = frames.map((frame, index) => `Imagem ${index + 1}: ${frame.timestampSeconds.toFixed(2)}s`).join("\n");
  const prompt = [
    "Analise visualmente os frames de um vídeo, na ordem apresentada.",
    "Identifique eventos visuais concretos relevantes para selecionar bons cortes curtos.",
    "Considere mudanças de cena, atividade na tela, textos legíveis, eventos de jogo e reações visuais.",
    "Não invente acontecimentos que não estejam visíveis. Se a evidência for incerta, omita o evento.",
    "Retorne somente JSON válido no formato: {\"visualEvents\":[{\"startSeconds\":0,\"endSeconds\":2,\"kind\":\"game_event\",\"description\":\"descrição objetiva\",\"intensity\":0.0}],\"sceneChanges\":[0]}.",
    "kind deve ser scene_change, screen_activity, on_screen_text, game_event ou other. intensity deve variar de 0 a 1 ou ser null.",
    `Contexto do vídeo: ${context.description ?? "não informado"}; atividade: ${context.mainActivity ?? "não informada"}; tipos: ${context.contentTypes.join(", ") || "não informados"}.`,
    "Timestamps dos frames:",
    timestamps,
  ].join("\n");

  const response = await fetch(`${config.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
    },
    body: JSON.stringify({
      model: config.model,
      temperature: 0,
      max_tokens: 2500,
      messages: [{
        role: "user",
        content: [{ type: "text", text: prompt }, ...imageParts],
      }],
    }),
    signal: AbortSignal.timeout(180_000),
  });
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 300);
    throw new AiGatewayError(response.status, `Falha no modelo visual local: ${detail || response.statusText}`, null, "local-vision");
  }
  const payload = await response.json() as { choices?: { message?: { content?: string | Array<{ type?: string; text?: string }> } }[] };
  const content = payload.choices?.[0]?.message?.content;
  const raw = typeof content === "string"
    ? content
    : Array.isArray(content) ? content.map((part) => part.text ?? "").join("\n") : "";
  if (!raw.trim()) throw new AiGatewayError(502, "O modelo visual local retornou uma resposta vazia.", null, "local-vision");

  const parsed = parseJsonResponse<{ visualEvents?: unknown[]; sceneChanges?: unknown[] }>(raw);
  const visualEvents = (Array.isArray(parsed.visualEvents) ? parsed.visualEvents : [])
    .map((event) => {
      const item = event as Record<string, unknown>;
      const startSeconds = Number(item.startSeconds);
      const endSeconds = Number(item.endSeconds);
      const kinds = ["scene_change", "screen_activity", "on_screen_text", "game_event", "other"];
      const kind = String(item.kind ?? "other");
      if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || startSeconds < 0 || endSeconds < startSeconds || !kinds.includes(kind)) return null;
      const intensityValue = item.intensity == null ? null : Number(item.intensity);
      return {
        startSeconds,
        endSeconds,
        kind: kind as PersistableVisualEvent["kind"],
        description: String(item.description ?? "").slice(0, 500),
        intensity: intensityValue != null && Number.isFinite(intensityValue) ? Math.max(0, Math.min(1, intensityValue)) : null,
      };
    })
    .filter((event): event is PersistableVisualEvent => event !== null)
    .slice(0, 100);
  const sceneChanges = (Array.isArray(parsed.sceneChanges) ? parsed.sceneChanges : [])
    .map(Number).filter((value) => Number.isFinite(value) && value >= 0).slice(0, 100);
  return {
    provider: "local",
    model: config.model,
    framesAnalyzed: frames.length,
    analyzedAt: new Date().toISOString(),
    visualEvents,
    sceneChanges,
  };
}
