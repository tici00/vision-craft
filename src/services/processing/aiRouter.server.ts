/**
 * Stable compatibility surface for the processing pipeline.
 * All calls are delegated to the free-only provider router.
 */
export {
  AiGatewayError,
  chatJson,
  chatText,
  getActiveAiProvider,
  parseJsonResponse,
  transcribeAudio,
  type AiProviderName,
  type ChatRequest,
  type ContentPart,
} from "./freeAiRouter.server";
