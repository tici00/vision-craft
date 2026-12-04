-- Enable the Supabase-managed scheduler and outbound HTTP extension.
-- The actual recurring job is intentionally not registered until the app has
-- a deployed HTTPS URL and RUNNER_CRON_TOKEN is stored in Supabase Vault.
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;
