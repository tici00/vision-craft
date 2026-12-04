-- Establish per-user ownership before enabling authenticated app access.
-- The project database is currently empty, so ownership can be required immediately.
ALTER TABLE public.projects
  ADD COLUMN IF NOT EXISTS owner_id uuid REFERENCES auth.users(id) ON DELETE CASCADE DEFAULT auth.uid();

ALTER TABLE public.projects
  ALTER COLUMN owner_id SET NOT NULL;

ALTER TABLE public.creator_performance_profiles
  ADD COLUMN IF NOT EXISTS owner_id uuid REFERENCES auth.users(id) ON DELETE CASCADE DEFAULT auth.uid();

ALTER TABLE public.creator_performance_profiles
  ALTER COLUMN owner_id SET NOT NULL;

-- No anonymous access to application tables. The service role bypasses RLS
-- for trusted server-side processing; authenticated users are scoped below.
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM anon;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM anon;
REVOKE ALL PRIVILEGES ON public.ai_provider_health FROM anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated;

DROP POLICY IF EXISTS "owner_access_projects" ON public.projects;
CREATE POLICY "owner_access_projects" ON public.projects
  FOR ALL TO authenticated
  USING (owner_id = auth.uid())
  WITH CHECK (owner_id = auth.uid());

DROP POLICY IF EXISTS "owner_access_creator_performance_profiles" ON public.creator_performance_profiles;
CREATE POLICY "owner_access_creator_performance_profiles" ON public.creator_performance_profiles
  FOR ALL TO authenticated
  USING (owner_id = auth.uid())
  WITH CHECK (owner_id = auth.uid());

-- Every child table is scoped through its owning project.
DO $$
DECLARE
  t record;
  policy_name text;
BEGIN
  FOR t IN
    SELECT table_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND column_name = 'project_id'
      AND table_name <> 'projects'
      AND table_name <> 'ai_provider_health'
  LOOP
    policy_name := 'owner_access_' || t.table_name;
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', policy_name, t.table_name);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL TO authenticated
       USING (EXISTS (
         SELECT 1 FROM public.projects p
         WHERE p.id = %I.project_id AND p.owner_id = auth.uid()
       ))
       WITH CHECK (EXISTS (
         SELECT 1 FROM public.projects p
         WHERE p.id = %I.project_id AND p.owner_id = auth.uid()
       ))',
      policy_name, t.table_name, t.table_name, t.table_name
    );
  END LOOP;
END $$;

-- Private buckets. File paths must begin with the owning project UUID.
INSERT INTO storage.buckets (id, name, public)
VALUES ('source-videos', 'source-videos', false)
ON CONFLICT (id) DO UPDATE SET public = false;

INSERT INTO storage.buckets (id, name, public)
VALUES ('generated-clips', 'generated-clips', false)
ON CONFLICT (id) DO UPDATE SET public = false;

DROP POLICY IF EXISTS "owner_access_source_videos" ON storage.objects;
CREATE POLICY "owner_access_source_videos" ON storage.objects
  FOR ALL TO authenticated
  USING (
    bucket_id = 'source-videos'
    AND EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id::text = (storage.foldername(name))[1]
        AND p.owner_id = auth.uid()
    )
  )
  WITH CHECK (
    bucket_id = 'source-videos'
    AND EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id::text = (storage.foldername(name))[1]
        AND p.owner_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "owner_access_generated_clips" ON storage.objects;
CREATE POLICY "owner_access_generated_clips" ON storage.objects
  FOR ALL TO authenticated
  USING (
    bucket_id = 'generated-clips'
    AND EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id::text = (storage.foldername(name))[1]
        AND p.owner_id = auth.uid()
    )
  )
  WITH CHECK (
    bucket_id = 'generated-clips'
    AND EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id::text = (storage.foldername(name))[1]
        AND p.owner_id = auth.uid()
    )
  );
