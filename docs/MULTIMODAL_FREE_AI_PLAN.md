# Multimodal free-provider architecture and implementation plan

## Non-negotiable product requirements

Vision Craft must use zero-priced providers for every operation that requires AI. There is no paid fallback, no silent billing path, and no model may be enabled merely because an API accepts its identifier. Provider eligibility must be verified against the provider's current published pricing and free-tier terms before release. Free tiers may impose quotas, concurrency limits, queues, or change over time; the product must expose those limits honestly.

Deterministic media operations (FFmpeg extraction, frame sampling, scene-change detection, muxing, storage transfers) are not AI-provider calls. They should run in the media worker and must be resumable independently of model calls.

## Current implementation (verified in source)

- Text analysis: `freeAiRouter.server.ts` supports OpenRouter's `openrouter/free` / explicitly free model IDs and an optional local OpenAI-compatible chat endpoint.
- Timestamped transcription: `transcribeAudio` currently uses one local Whisper-compatible endpoint configured by `LOCAL_TRANSCRIPTION_BASE_URL`. It is not routed across independent providers.
- Candidate selection: `clipSelection.server.ts` sends transcript text to `chatJson`; it does not currently include visual evidence.
- Visual analysis: contracts define `VisualAnalysisService`, `VisualEvent`, `WebcamEvent`, and an `analyzing_video` stage, but the production short-clips pipeline does not execute a visual-analysis provider.
- Media rendering: the app delegates rendering to the separate FFmpeg worker using persisted asynchronous render-job IDs. Worker availability does not by itself prove long-video capacity.
- The pipeline and the provider contracts have overlapping/legacy abstractions. The implementation must consolidate around one task router rather than creating a second pipeline.

## Target task capabilities

The provider registry and router must select providers by capability, not by a single global provider name:

1. speech recognition with timestamped segments and language detection;
2. text understanding, summarization, topic/semantic analysis and candidate generation;
3. image/frame understanding (including visual descriptions and on-screen text where supported);
4. multimodal reasoning over aligned transcript + sampled frames;
5. optional audio-event classification when a genuinely free provider is available.

For each capability, adapters declare input limits, supported formats/languages, output contract, pricing evidence/review date, quota behavior, and health state. A provider that cannot meet the task's output contract (for example, transcription without timestamps when timestamps are required) is not eligible for that task.

## Routing and recovery behavior

- Keep a strict free-only allowlist. Unknown pricing is ineligible, not presumed free.
- Support multiple independent provider adapters per capability; do not count multiple models behind the same aggregator as independent infrastructure.
- Rank eligible providers using capability fit, recent success, latency, quota/cooldown, and quality signals.
- Classify rate limits, quota exhaustion, authentication failures, unsupported inputs, timeouts, 5xx, malformed outputs, and content-policy refusals separately.
- Retry transient failures with bounded exponential backoff and jitter; open a circuit after repeated failures.
- Persist task-level checkpoints and provider-neutral outputs. A fallback must resume the same unit of work without redoing completed chunks.
- If every free provider for a capability is unavailable, persist a waiting state and retry later. Never silently switch to a paid endpoint.
- Do not retry deterministic invalid-input or authentication errors indefinitely.
- Store provider/model identifiers and non-secret diagnostics with each task for auditability.

## Long-video processing requirements

- Segment audio and frame sampling into bounded, timestamp-aligned units.
- Persist completion per unit and per stage; use idempotency keys for worker jobs and rendered clips.
- Limit concurrency and batch size based on worker memory/CPU and provider quotas.
- Keep source timestamps stable when chunks are retried or processed by another provider.
- Distinguish extraction, transcription, analysis, candidate selection, rendering, and storage failures in logs and UI.
- A long render must remain asynchronous and resumable; do not rely on one HTTP request remaining open for the entire render.
- Validate with progressively longer non-sensitive fixtures (1, 5, 15, 30, 60 minutes), then test a 58-minute source.

## Visual-analysis requirements

- Extract representative frames and scene-change frames with FFmpeg in the worker; avoid sending the full video to a model.
- Sample at configurable intervals and around scene changes, with deduplication and a per-minute frame budget.
- Use image-capable free providers only when their current free terms and image input support are verified.
- Persist frame timestamp, image reference, provider/model, structured description, confidence, and any detected visual event.
- Align visual events with transcript segments on the source timeline before candidate scoring.
- Do not mark the UI stage as complete unless real frame analysis returned and was persisted. If no eligible vision provider is available, wait or report that capability as unavailable; never fabricate progress.

## Rollout sequence

1. **Environment and deployment correctness:** document all Supabase and worker variables, remove any assumption that Lovable Cloud supplies them, and verify server/client key boundaries.
2. **Provider foundation:** introduce capability-specific provider contracts, a strict free-tier eligibility registry, health/quota tracking, and provider-neutral task checkpoints. Keep the existing chat API as a compatibility facade.
3. **Transcription routing:** add independent timestamp-capable adapters and tests for rate-limit fallback, partial chunk preservation, malformed output, and total provider exhaustion.
4. **Vision pipeline:** implement bounded frame extraction, image-provider adapters, persisted visual events, and real progress stages.
5. **Multimodal scoring:** combine visual events and transcript evidence in candidate selection without changing existing ranking behavior when visual analysis is disabled.
6. **Long-job hardening:** instrument the worker, bound batches/concurrency, improve idempotency and retries, and test long-duration fixtures.
7. **Results UX:** embed a player in each clip card while preserving download, discard, and delete actions.

## Acceptance gates

- No paid model or endpoint can be reached through any task adapter.
- Every capability has at least two independent free provider options before it is described as multi-provider cloud routing; a local self-hosted option may be an additional fallback.
- Automated tests cover provider fallback and checkpoint continuity for every capability.
- Tests prove that a failed chunk does not erase completed chunks.
- Visual progress is backed by persisted visual-analysis results.
- Long-video tests show bounded memory, resumable jobs, and successful rendering at the target duration.
- Existing project creation, upload, short-clip rendering, download, and deletion flows remain regression-tested.

## Explicit non-goals

- Do not change the Supabase schema until a concrete persisted-data requirement is identified.
- Do not remove the existing Render worker until a replacement has passed end-to-end tests.
- Do not commit credentials or copy secrets into `.env`; local secrets belong in ignored `.env.local`, and hosted secrets belong in the server environment.
- Do not claim a provider is free forever. Eligibility must be rechecked before enabling it.
