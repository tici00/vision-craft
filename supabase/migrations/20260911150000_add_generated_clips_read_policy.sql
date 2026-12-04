-- Public read policies were intentionally retired.
-- The 20261204190000_add_user_ownership_and_private_storage migration
-- creates owner-scoped authenticated access for generated-clips instead.
DROP POLICY IF EXISTS "Open read generated clips" ON storage.objects;
DROP POLICY IF EXISTS "Allow generated clips signed reads" ON storage.objects;
