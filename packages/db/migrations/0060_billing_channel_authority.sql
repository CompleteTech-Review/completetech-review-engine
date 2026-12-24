-- Validate all tenants before installing the constraints. Never rewrite history.
ALTER TABLE billing_accounts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE billing_channels NO FORCE ROW LEVEL SECURITY;
SET LOCAL row_security = off;
DO $$
DECLARE coverage_from timestamptz := clock_timestamp();
BEGIN
  IF EXISTS (
    SELECT 1 FROM billing_channels a JOIN billing_channels b
      ON a.billing_account_id = b.billing_account_id AND a.id < b.id
      AND a.authoritative AND b.authoritative
      AND tstzrange(a.effective_from, a.effective_to, '[)') && tstzrange(b.effective_from, b.effective_to, '[)')
  ) THEN
    RAISE EXCEPTION 'billing channel authority migration: overlapping authoritative history';
  END IF;
  IF EXISTS (
    SELECT 1 FROM billing_accounts a
    WHERE NOT COALESCE((SELECT range_agg(tstzrange(c.effective_from, c.effective_to, '[)'))
      @> tstzrange(coverage_from, NULL, '[)') FROM billing_channels c
      WHERE c.billing_account_id = a.id AND c.authoritative), false)
  ) THEN
    RAISE EXCEPTION 'billing channel authority migration: account lacks continuous current and future authority';
  END IF;
END;
$$;
ALTER TABLE billing_accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE billing_channels FORCE ROW LEVEL SECURITY;
SET LOCAL row_security = on;

ALTER TABLE billing_channels ADD CONSTRAINT billing_channels_authority_no_overlap
  EXCLUDE USING gist (billing_account_id WITH =, tstzrange(effective_from, effective_to, '[)') WITH &&)
  WHERE (authoritative) DEFERRABLE INITIALLY DEFERRED;

-- Acquire the same per-tenant lock before any account or channel mutation.
-- Read committed gives the deferred check a fresh snapshot after lock acquisition.
CREATE FUNCTION lock_billing_channel_authority() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE old_tenant uuid; new_tenant uuid; target uuid;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'billing channel authority requires read committed isolation';
  END IF;
  IF TG_OP <> 'INSERT' THEN old_tenant := OLD.tenant_id; END IF;
  IF TG_OP <> 'DELETE' THEN new_tenant := NEW.tenant_id; END IF;
  FOR target IN SELECT DISTINCT t FROM unnest(ARRAY[old_tenant, new_tenant]) AS t
                WHERE t IS NOT NULL ORDER BY t LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('billing-authority:' || TG_TABLE_SCHEMA || ':' || target::text, 0));
  END LOOP;
  RETURN COALESCE(NEW, OLD);
END;
$$;
CREATE TRIGGER billing_accounts_authority_lock BEFORE INSERT OR UPDATE OR DELETE ON billing_accounts
  FOR EACH ROW EXECUTE FUNCTION lock_billing_channel_authority();
CREATE TRIGGER billing_channels_authority_lock BEFORE INSERT OR UPDATE OR DELETE ON billing_channels
  FOR EACH ROW EXECUTE FUNCTION lock_billing_channel_authority();

-- TRUNCATE does not fire row triggers and could otherwise erase authority.
CREATE FUNCTION prevent_billing_channel_truncate() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'billing channels cannot be truncated';
END;
$$;
CREATE TRIGGER billing_channels_prevent_truncate BEFORE TRUNCATE ON billing_channels
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_billing_channel_truncate();

-- Trigger-only definer uses the affected tenant context even if the caller changed
-- its context before deferred constraints run. Restore the caller's setting on exit.
CREATE FUNCTION check_billing_channel_authority() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE old_tenant uuid; new_tenant uuid; target uuid; valid boolean;
  saved_context text := current_setting('app.tenant_id', true);
  -- The first channel may have been provisioned after BEGIN. Take one
  -- validation instant for both affected tenants, after acquiring their locks.
  coverage_from timestamptz := clock_timestamp();
BEGIN
  IF TG_TABLE_SCHEMA IS DISTINCT FROM (SELECT n.nspname FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace WHERE t.tgrelid=TG_RELID AND t.tgname=TG_NAME) THEN
    RAISE EXCEPTION 'invalid billing authority trigger target';
  END IF;
  IF TG_OP <> 'INSERT' THEN old_tenant := OLD.tenant_id; END IF;
  IF TG_OP <> 'DELETE' THEN new_tenant := NEW.tenant_id; END IF;
  FOR target IN SELECT DISTINCT t FROM unnest(ARRAY[old_tenant, new_tenant]) AS t WHERE t IS NOT NULL LOOP
    PERFORM set_config('app.tenant_id', target::text, true);
    EXECUTE format('SELECT NOT EXISTS (SELECT 1 FROM %I.billing_accounts a WHERE a.tenant_id=$1 AND NOT COALESCE((SELECT range_agg(tstzrange(c.effective_from,c.effective_to,''[)'')) @> tstzrange($2,NULL,''[)'') FROM %I.billing_channels c WHERE c.billing_account_id=a.id AND c.authoritative),false))', TG_TABLE_SCHEMA, TG_TABLE_SCHEMA)
      INTO valid USING target, coverage_from;
    IF NOT valid THEN
      RAISE EXCEPTION 'tenant % must have exactly one authoritative billing channel continuously from now onward', target;
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', COALESCE(saved_context, ''), true);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION check_billing_channel_authority() FROM PUBLIC;
DROP TRIGGER billing_accounts_require_channel ON billing_accounts;
DROP TRIGGER billing_channels_one_authoritative ON billing_channels;
CREATE CONSTRAINT TRIGGER billing_accounts_require_channel AFTER INSERT OR UPDATE OR DELETE ON billing_accounts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_billing_channel_authority();
CREATE CONSTRAINT TRIGGER billing_channels_one_authoritative AFTER INSERT OR UPDATE OR DELETE ON billing_channels
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_billing_channel_authority();

-- This is a read-only projection; it does not provision an account or grant access.
-- Pin the migration schema, with temporary relations last, independent of the caller.
CREATE FUNCTION current_billing_channel() RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY INVOKER AS $$
DECLARE
  target uuid;
  tenant_exists boolean;
  account_exists boolean;
  active_count bigint;
  active_channel text;
BEGIN
  PERFORM pg_catalog.set_config('search_path', pg_catalog.format('pg_catalog, %I, pg_temp', (pg_catalog.current_schemas(false))[1]), true);
  target := tenant_context_id();
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'billing channel lookup requires read committed isolation';
  END IF;
  IF NOT pg_catalog.row_security_active('tenants'::regclass)
     OR NOT pg_catalog.row_security_active('billing_accounts'::regclass)
     OR NOT pg_catalog.row_security_active('billing_channels'::regclass) THEN
    RAISE EXCEPTION 'billing channel lookup requires active row security' USING ERRCODE = '42501';
  END IF;
  -- One statement gives all three reads the same read-committed snapshot.
  SELECT EXISTS (SELECT 1 FROM tenants WHERE id = target),
         EXISTS (SELECT 1 FROM billing_accounts WHERE tenant_id = target),
         count(*), min(channel)
    INTO tenant_exists, account_exists, active_count, active_channel
    FROM billing_channels
   WHERE tenant_id = target AND authoritative
     AND effective_from <= statement_timestamp()
     AND (effective_to IS NULL OR statement_timestamp() < effective_to);
  IF NOT tenant_exists THEN
    RAISE EXCEPTION 'billing channel lookup requires an existing tenant' USING ERRCODE = '42501';
  END IF;
  IF NOT account_exists AND active_count = 0 THEN
    RETURN 'disabled';
  END IF;
  IF NOT account_exists OR active_count <> 1 THEN
    RAISE EXCEPTION 'billing channel authority is missing or ambiguous';
  END IF;
  RETURN active_channel;
END;
$$;

DO $$
DECLARE target_schema text := current_schema();
BEGIN
  EXECUTE format('ALTER FUNCTION %I.current_billing_channel() SET search_path TO %I', target_schema, target_schema);
END;
$$;
