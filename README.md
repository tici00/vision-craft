# Vision Craft

Create a production-ready full-stack desktop-first web app called AI Video Editor. Build the base application, not a landing page or static prototype. The app should start directly on a Projects dashboard and be structured for long-video AI editing workflows. Use a modern dark UI with a professional creative-tool feel, spacious layout, strong typography, subtle microinteractions, and clean shadcn/ui components. Avoid generic corporate dashboard styling, excessive gradients, neon colors, or clutter.

Core product goal: users upload a long video/live recording and choose one or more outputs: (1) short clips, (2) highlights video around 10–15 minutes or custom duration, and (3) a long edited version that removes low-value sections while preserving context. The architecture must be prepared for real async processing later, including jobs, queue, status, progress, cancellation, errors, and future integration with video analysis, transcription, silence detection, visual analysis, and rendering. Do not fake AI processing as if it were real; if demo/mock data is used, it must be clearly isolated from production logic.

Build these main areas and routes/pages: Projects dashboard, New Project upload flow, Edit Configuration, Processing page, Project detail page, Results page, and a reusable timeline/segment review area. The app should support a sidebar navigation and top bar, with clear empty/loading/error states.

Projects dashboard: show a New Project button, recent projects, project name, source file name, duration, date, processing type, status badge, and thumbnail when available. Include statuses Draft, Ready to process, Queued, Processing, Analyzing, Generating clips, Rendering, Completed, Error.

New Project: large drag-and-drop upload zone with select file button, file preview, project name, source file details, ability to replace/remove the selected video before continuing.

Edit Configuration: allow selecting one or more output goals with large cards. Goal 1: Short clips. Goal 2: Highlights video with preset durations 10 min, 15 min, or custom. Goal 3: Long edited video with intensity options Conservative, Balanced, Aggressive. Show a summary when multiple goals are selected.

Processing page: dedicated detailed progress view, not a spinner. Show overall percent, current step, elapsed time, only show ETA when real data exists, cancel processing button, and continue-using-app feeling. Design for async jobs and updateable status. Include step list such as video prepared, audio extracted, transcribing speech, analyzing moments, creating timeline, generating videos, finalizing.

Results page: tabs for Clips, Highlights, and Edited Long Video. For clips, show thumbnail, title, duration, source start time, category, relevance/confidence, preview, keep, delete, and future export actions. For highlights, show final duration, segments used, preview, reorder future capability, add/remove segments future capability, export future capability. For long edited video, show original duration, final duration, removed time, cuts count, and approximate removal percent plus a timeline visualization of kept and cut regions.

Project detail page: top bar with project name, status, actions; main preview area; metadata; right-side configuration and stats panel; and a segment timeline. Use a conceptual segment model with start, end, duration, decision, score, reason, category, and related result. Make it ready for manual review and future AI explanations.

Data model and architecture: create typed models and reusable components. Include Project, ProcessingJob, EditConfiguration, VideoSegment, ShortClip, GeneratedVideo. Create a separate service layer for future backend integration, e.g. videoProcessingService with methods like createProject, uploadVideo, createProcessingJob, getJobStatus, cancelJob, getProjectAnalysis, getGeneratedClips, getHighlightsVideo, getEditedLongVideo, exportResult. Keep UI separate from processing logic. Prepare persistence for projects, configs, jobs, segments, and results; store large videos externally and keep references in DB. Use a database-backed architecture ready for Supabase/PostgreSQL if needed.

Implement the initial MVP with real functionality for: create project, list projects, open project, delete project; video selection and validation; configuration selection; job creation/status; processing page; results page skeleton; timeline structure; persistent project records; and a codebase organized into reusable components and clear folders. No login, subscriptions, or payments in this first version. Desktop-first responsive behavior for 1440px and 1920px, but still usable on smaller screens.

Important: start the app in the projects area. Provide realistic empty states and loading states. If you use mock/demo results for the first build, clearly separate them from the real processing layer so they can be swapped later without refactoring the UI.

## Development and GitHub workflow

This project is developed and maintained directly in GitHub. Lovable is not part
of the current development or deployment workflow.

### Local development

Requirements: Bun (the repository uses `bun.lock`).

```sh
git clone https://github.com/tici00/vision-craft.git
cd vision-craft
cp .env.example .env.local
bun install --frozen-lockfile
bun run dev
```

Fill in `.env.local` with the required Supabase values before running the app.
Never commit `.env.local` or real credentials.

### GitHub Actions

The `Independent Build` workflow runs tests and a production build on pushes
to `main` and pull requests. Repository Variables provide only the public
Supabase URL and publishable key at build time. The Supabase service-role key
is a server-only secret and must never be exposed to client bundles.

The GitHub Actions secret `SUPABASE_SERVICE_ROLE_KEY` is available to trusted
workflow steps, but storing it in GitHub does not create a running application
server. A deployment/runtime host still needs to be selected and configured
before the full-stack app can be used online.

## Free-only AI provider routing

Implemented capability routes:
- Text: Gemini 3.1 Flash-Lite → OpenRouter free route → optional local model.
- Timestamped transcription: Groq Whisper large-v3-turbo → optional local Whisper.
- Visual analysis: Gemini vision → optional local vision model.

Cloud providers are opt-in via `GEMINI_FREE_TIER_ONLY=true` and
`GROQ_FREE_TIER_ONLY=true`, alongside their API keys. These flags are operator
attestations, not automatic billing checks: enable them only after confirming
the Google/Groq account is on its free tier with no billing or automatic paid
overage. Do not attach a payment method to credentials intended to remain
free-only. Google states free-tier Gemini content may be used to improve its
products; do not send sensitive material through that route.

Groq transcription uses timestamped `verbose_json` and rejects files above
the documented 25 MB free-tier limit. Audio chunks are checkpointed
individually; visual analysis is checkpointed in two-frame batches. Provider
failure switches to the next eligible provider for the pending chunk/batch,
without repeating completed work. If all eligible providers fail, processing
pauses rather than using a paid API.

The currently implemented independent vendors are Google, Groq and
OpenRouter (one aggregator, not one provider per model), plus optional
self-hosted inference. Cross-instance global quota accounting is not yet
implemented, and account-specific quotas/billing state cannot be verified by
the app.


## Additional free AI provider routes

This branch expands the capability router with two additional independent
vendors, subject to explicit free-only operator opt-in:

- **NVIDIA NIM:** text reasoning through the NVIDIA API Catalog endpoint
  `https://integrate.api.nvidia.com/v1/chat/completions`. NVIDIA states that
  Developer Program members have free API endpoint access for prototyping.
  The app pins a single model ID and only enables this route when
  `NVIDIA_NIM_FREE_ENDPOINT_ONLY=true` is explicitly set after confirming
  that the selected model is currently labelled **Free Endpoint** in the
  catalog. No arbitrary model override or paid model routing is supported.
- **Cloudflare Workers AI:** Whisper Large v3 Turbo transcription is inserted
  after Groq and before local Whisper. It requires a Cloudflare Workers **Free**
  account, a Workers AI API token, and
  `CLOUDFLARE_WORKERS_FREE_PLAN_ONLY=true`. Cloudflare documents a 10,000
  Neurons/day free allocation; on Workers Free, requests beyond the free
  allocation fail. Do not use a Workers Paid account, prepaid AI Gateway
  credits, or paid-only models with this integration.

New environment variables:

```dotenv
AI_PROVIDER_ORDER=gemini,nvidia,cloudflare,openrouter,local
NVIDIA_API_KEY=
NVIDIA_NIM_FREE_ENDPOINT_ONLY=false
GROQ_API_KEY=
GROQ_FREE_TIER_ONLY=false
CLOUDFLARE_ACCOUNT_ID=
CLOUDFLARE_API_TOKEN=
CLOUDFLARE_WORKERS_FREE_PLAN_ONLY=false
```

Cloudflare transcription returns timed segments from Whisper's segment/VTT
output. If a provider reaches a quota or fails, the current audio chunk moves
to the next configured free route; completed chunks remain checkpointed.

**Not included:** Cohere trial keys are limited to evaluation/prototyping and
are not a recurring production entitlement. SambaNova's current official
Plans page describes adding a payment method and purchasing credits for its
Free plan, so it is not treated as a verified no-payment recurring API tier.
Neither is enabled.

Free-tier limits and endpoint labels can change. The flags are operator
attestations; Vision Craft cannot remotely inspect billing status. Never set
them unless the provider account is genuinely on the stated free tier with
paid billing disabled.


Cloudflare provider routes are task-specific. The same Workers Free account
allocation is shared across its text, vision and transcription requests; the
free quota is not multiplied by using multiple models. The app does not yet
have a persistent, cross-instance Neurons ledger, so keep the account on the
Workers Free plan where excess requests fail rather than switch to Workers
Paid or prepaid credits.

## Shared AI provider health

Provider cooldowns for text, timestamped transcription, and visual analysis are
shared across app instances through the server-only Supabase service-role client.
The migration
`supabase/migrations/20261204150000_add_shared_ai_provider_health.sql`
creates a private health table and an atomic database function for recording
success/failure and cooldown state. The table has RLS enabled and grants access
only to the service role; the RPC is not executable by anonymous or
authenticated client roles.

Apply the migration to the Supabase project before deploying this branch.
Until it is applied, provider health falls back to process-local memory and is
not shared across instances. The persisted state is a circuit breaker, not a
usage/quota ledger: it does not estimate Cloudflare Neurons or guarantee
account-level billing limits.
