# Vision Craft — repository instructions

This project is developed directly in GitHub. Do not add dependencies on Lovable,
Lovable Cloud, or external visual editors.

## Safety
- Never commit .env, .env.local, API tokens, service-role keys, or provider credentials.
- Keep SUPABASE_SERVICE_ROLE_KEY server-only. Never expose it through VITE_ variables.
- All user-owned records and Storage objects must be protected by owner-scoped RLS.
- Do not add permissive anon policies to application data or private Storage buckets.

## Workflow
- Use Bun and the committed bun.lock.
- Run `bun test` and `bun run build` for meaningful code changes.
- Keep Supabase migrations in supabase/migrations and apply them in chronological dependency order.
- Never rewrite published main history.
