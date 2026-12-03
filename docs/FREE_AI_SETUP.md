# Free AI setup

Vision Craft's AI router is free-only. It never calls OpenAI, Gemini, or another paid API as a fallback.

## 1. Cloud text analysis (OpenRouter)

1. Create an OpenRouter account and generate an API key.
2. Store the key as a server-side environment variable named `OPENROUTER_API_KEY`.
3. Keep `OPENROUTER_FREE_MODEL=openrouter/free`.
4. Keep `AI_PROVIDER_ORDER=openrouter,local` to try the free cloud route first and then local inference.

The router rejects cloud model IDs that are not `openrouter/free` or a model ID ending in `:free`. Free routes can still have request limits, queues, and changing availability.

**Never** put the key in a `VITE_*` variable, frontend code, a committed `.env` file, or source control.

## 2. Local text analysis (optional)

For an OpenAI-compatible local chat server, configure:

```dotenv
LOCAL_AI_BASE_URL=http://127.0.0.1:11434/v1
LOCAL_ANALYSIS_MODEL=qwen2.5:7b-instruct
AI_PROVIDER_ORDER=openrouter,local
```

For Ollama, install and pull the model before running Vision Craft. The model name must match a model installed locally. Local inference has no API fee, but uses the machine's memory, CPU/GPU, and electricity.

## 3. Timestamped transcription (local only)

The current implementation does **not** use a cloud speech API. Configure a local service that exposes an OpenAI-compatible `POST /audio/transcriptions` endpoint and returns `verbose_json` with timestamped `segments`:

```dotenv
LOCAL_TRANSCRIPTION_BASE_URL=http://127.0.0.1:8080/v1
LOCAL_TRANSCRIPTION_MODEL=whisper-1
```

Ollama's chat endpoint alone is not a transcription server. Use a local Whisper-compatible service (for example, a LocalAI deployment configured with a Whisper model) and set the base URL to that service. The model name is the model identifier configured in that server.

## 4. Where to set environment variables

- **Local development:** create `.env.local` in the project root. This filename is ignored by Git. Do not add secrets to the tracked `.env` file.
- **Hosted deployment:** add the variables to the backend/server environment in the hosting provider's secret/environment settings, then redeploy/restart the server.
- These values must be available to the **server process** that runs the TanStack Start/Nitro processing routes and worker. They are not frontend build-time variables.

Restart the server after changing environment variables.

## 5. Verify

Run:

```sh
bun install --frozen-lockfile
bun test
bun run build
```

The automated tests validate fallback behavior, paid-model rejection, and the job runner's cooldown wait. They use mocked provider responses; they do not prove that an external account key, local Whisper server, Supabase project, storage, or video worker is configured correctly.

For an end-to-end test, use a short non-sensitive video, confirm that the processing server can reach the configured providers, and verify that the resulting transcript contains timestamped segments. If every free analysis provider is unavailable, the job waits/retries; it must never switch to a paid route.
