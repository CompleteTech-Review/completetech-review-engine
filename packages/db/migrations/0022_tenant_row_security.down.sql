-- Test-only rollback; disabling RLS in a deployed system is a security downgrade.
DO $$
DECLARE target record;
DECLARE target_schema text := current_schema();
BEGIN
  FOR target IN
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = target_schema AND c.relkind IN ('r', 'p')
      AND (c.relname = 'tenants' OR EXISTS (
        SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid
          AND a.attname = 'tenant_id' AND a.attnum > 0 AND NOT a.attisdropped))
  LOOP
    EXECUTE format('DROP POLICY ctr_tenant_guard ON %I.%I', target_schema, target.relname);
    EXECUTE format('DROP POLICY ctr_tenant_access ON %I.%I', target_schema, target.relname);
    EXECUTE format('ALTER TABLE %I.%I NO FORCE ROW LEVEL SECURITY', target_schema, target.relname);
    EXECUTE format('ALTER TABLE %I.%I DISABLE ROW LEVEL SECURITY', target_schema, target.relname);
  END LOOP;
END;
$$;
DROP FUNCTION tenant_context_id();
