import { supabaseAdmin } from "@/integrations/supabase/client.server";

export type AiCapability = "text" | "transcription" | "vision";
export type SharedProviderHealth = { failures: number; cooldownUntil: number };

const localFallback = new Map<string, SharedProviderHealth>();
const keyOf = (capability: AiCapability, provider: string) => `${capability}:${provider}`;

function localState(capability: AiCapability, provider: string): SharedProviderHealth {
  return localFallback.get(keyOf(capability, provider)) ?? { failures: 0, cooldownUntil: 0 };
}

/**
 * Shared circuit-breaker state. Supabase is authoritative when available;
 * process-local state is only a resilience fallback if the database is offline.
 */
export async function getSharedProviderHealth(
  capability: AiCapability,
  provider: string,
): Promise<SharedProviderHealth> {
  try {
    const db = supabaseAdmin as any;
    const { data, error } = await db
      .from("ai_provider_health")
      .select("failure_count,cooldown_until")
      .eq("capability", capability)
      .eq("provider", provider)
      .maybeSingle();
    if (error) throw error;
    const state = {
      failures: Number(data?.failure_count ?? 0),
      cooldownUntil: data?.cooldown_until ? new Date(data.cooldown_until).getTime() : 0,
    };
    localFallback.set(keyOf(capability, provider), state);
    return state;
  } catch (error) {
    console.warn("[AI provider health] Supabase read unavailable; using process-local circuit state.", error);
    return localState(capability, provider);
  }
}

export async function recordSharedProviderSuccess(
  capability: AiCapability,
  provider: string,
): Promise<void> {
  localFallback.set(keyOf(capability, provider), { failures: 0, cooldownUntil: 0 });
  try {
    const db = supabaseAdmin as any;
    const { error } = await db.rpc("record_ai_provider_health", {
      p_capability: capability,
      p_provider: provider,
      p_success: true,
      p_cooldown_ms: 0,
      p_error: null,
    });
    if (error) throw error;
  } catch (error) {
    console.warn("[AI provider health] Could not persist provider success.", error);
  }
}

export async function recordSharedProviderFailure(
  capability: AiCapability,
  provider: string,
  cooldownMs: number,
  errorMessage: string,
): Promise<SharedProviderHealth> {
  const prior = localState(capability, provider);
  const next = {
    failures: prior.failures + 1,
    cooldownUntil: Date.now() + cooldownMs * Math.min(prior.failures + 1, 5),
  };
  localFallback.set(keyOf(capability, provider), next);
  try {
    const db = supabaseAdmin as any;
    const { error } = await db.rpc("record_ai_provider_health", {
      p_capability: capability,
      p_provider: provider,
      p_success: false,
      p_cooldown_ms: cooldownMs,
      p_error: errorMessage.slice(0, 500),
    });
    if (error) throw error;
    // Re-read the atomic database result so this instance follows the shared count.
    return await getSharedProviderHealth(capability, provider);
  } catch (error) {
    console.warn("[AI provider health] Could not persist provider failure; using process-local state.", error);
    return next;
  }
}
