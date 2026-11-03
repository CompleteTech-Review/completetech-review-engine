-- 0017: drop tenancy indexes already covered by existing unique constraints.
-- organizations and roles are covered by their (tenant_id, ...) unique keys;
-- repositories.tenant_id/full_name is the exact unique key on the table.
-- Qualify every drop with current_schema() so an absent index in a throwaway schema
-- cannot resolve to a same-named index in public.

DO $$
BEGIN
  EXECUTE format(
    'DROP INDEX IF EXISTS %I.%I',
    current_schema(),
    'organizations_tenant_id_idx'
  );
  EXECUTE format(
    'DROP INDEX IF EXISTS %I.%I',
    current_schema(),
    'roles_tenant_id_idx'
  );
  EXECUTE format(
    'DROP INDEX IF EXISTS %I.%I',
    current_schema(),
    'repositories_tenant_full_name_idx'
  );
END
$$;
