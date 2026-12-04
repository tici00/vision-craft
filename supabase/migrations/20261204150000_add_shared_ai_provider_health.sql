-- Shared provider circuit-breaker state across Vision Craft app instances.
-- The service-role server client is the only principal allowed to read/write this table.
CREATE TABLE IF NOT EXISTS public.ai_provider_health (
  capability text NOT NULL CHECK (capability IN ('text', 'transcription', 'vision')),
  provider text NOT NULL CHECK (length(provider) BETWEEN 1 AND 80),
  failure_count integer NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
  cooldown_until timestamptz,
  last_error text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (capability, provider)
);

ALTER TABLE public.ai_provider_health ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ai_provider_health FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.ai_provider_health TO service_role;

CREATE OR REPLACE FUNCTION public.record_ai_provider_health(
  p_capability text,
  p_provider text,
  p_success boolean,
  p_cooldown_ms integer DEFAULT 30000,
  p_error text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_capability NOT IN ('text', 'transcription', 'vision')
     OR p_provider IS NULL OR length(p_provider) < 1 OR length(p_provider) > 80 THEN
    RAISE EXCEPTION 'Invalid provider health key';
  END IF;

  INSERT INTO public.ai_provider_health (
    capability, provider, failure_count, cooldown_until, last_error, updated_at
  ) VALUES (
    p_capability,
    p_provider,
    CASE WHEN p_success THEN 0 ELSE 1 END,
    CASE WHEN p_success THEN NULL ELSE now() + make_interval(secs => GREATEST(0, p_cooldown_ms)::double precision / 1000.0) END,
    CASE WHEN p_success THEN NULL ELSE left(coalesce(p_error, 'provider failure'), 500) END,
    now()
  )
  ON CONFLICT (capability, provider) DO UPDATE SET
    failure_count = CASE WHEN p_success THEN 0 ELSE ai_provider_health.failure_count + 1 END,
    cooldown_until = CASE
      WHEN p_success THEN NULL
      ELSE now() + make_interval(secs => (
        GREATEST(0, p_cooldown_ms)::double precision
        * LEAST(ai_provider_health.failure_count + 1, 5)
      ) / 1000.0)
    END,
    last_error = CASE WHEN p_success THEN NULL ELSE left(coalesce(p_error, 'provider failure'), 500) END,
    updated_at = now();
END;
$$;

REVOKE ALL ON FUNCTION public.record_ai_provider_health(text, text, boolean, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_ai_provider_health(text, text, boolean, integer, text) TO service_role;
