-- Tenant isolation applies to every current tenant table, including the root.
-- No login, credential, cluster role or production grant is created here.
CREATE FUNCTION tenant_context_id() RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path TO pg_catalog AS $$
DECLARE context text := current_setting('app.tenant_id', true);
BEGIN
  IF context IS NULL OR context !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'a valid tenant context is required' USING ERRCODE = '42501';
  END IF;
  RETURN context::uuid;
END;
$$;

DO $$
DECLARE target record;
DECLARE predicate text;
DECLARE target_schema text := current_schema();
BEGIN
  FOR target IN
    SELECT c.relname, CASE WHEN c.relname = 'tenants' THEN 'id' ELSE 'tenant_id' END AS tenant_column
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = target_schema AND c.relkind IN ('r', 'p')
      AND (c.relname = 'tenants' OR EXISTS (
        SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid
          AND a.attname = 'tenant_id' AND a.attnum > 0 AND NOT a.attisdropped))
    ORDER BY c.relname
  LOOP
    predicate := format('%I = %I.tenant_context_id()', target.tenant_column, target_schema);
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', target_schema, target.relname);
    EXECUTE format('ALTER TABLE %I.%I FORCE ROW LEVEL SECURITY', target_schema, target.relname);
    EXECUTE format('CREATE POLICY ctr_tenant_access ON %I.%I AS PERMISSIVE FOR ALL TO PUBLIC USING (%s) WITH CHECK (%s)',
      target_schema, target.relname, predicate, predicate);
    -- Restrictive guard prevents a later broad permissive policy widening access.
    EXECUTE format('CREATE POLICY ctr_tenant_guard ON %I.%I AS RESTRICTIVE FOR ALL TO PUBLIC USING (%s) WITH CHECK (%s)',
      target_schema, target.relname, predicate, predicate);
  END LOOP;
END;
$$;

-- Unknown-tenant denial history remains a separate, unscoped store with its
-- existing grants unchanged. Tenant service role checks reject any access to it.
