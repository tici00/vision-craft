/**
 * Deprecated compatibility module.
 *
 * The former OpenAI gateway has been removed from the runtime path.
 * All processing calls must go through the free-only router.
 */
export {
  AiGatewayError,
  chatJson,
  chatText,
  parseJsonResponse,
  transcribeAudio,
  type ChatRequest,
  type ContentPart,
} from "./freeAiRouter.server";

export const ANALYSIS_MODEL = process.env["OPENROUTER_FREE_MODEL"] ?? "openrouter/free";
export const TRANSCRIPTION_MODEL = process.env["LOCAL_TRANSCRIPTION_MODEL"] ?? "whisper-1";
