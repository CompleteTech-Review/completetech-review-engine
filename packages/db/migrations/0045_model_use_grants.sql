-- Exact-version permissions; this migration provisions no grants or privileges.
CREATE TABLE model_use_grant_locks (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  actor_type text NOT NULL CHECK (actor_type IN ('user', 'github_app', 'system')),
  actor_id text NOT NULL CHECK (actor_id ~ '^[A-Za-z0-9_.:@-]{1,128}$'),
  PRIMARY KEY (tenant_id, actor_type, actor_id)
);

CREATE TABLE model_use_grants (
  tenant_id uuid NOT NULL,
  actor_type text NOT NULL CHECK (actor_type IN ('user', 'github_app', 'system')),
  actor_id text NOT NULL CHECK (actor_id ~ '^[A-Za-z0-9_.:@-]{1,128}$'),
  model_id uuid NOT NULL,
  model_version integer NOT NULL CHECK (model_version > 0),
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at)
    AND expires_at >= TIMESTAMPTZ '0001-01-01 00:00:00+00'
    AND expires_at < TIMESTAMPTZ '10000-01-01 00:00:00+00'),
  revoked_at timestamptz CHECK (revoked_at IS NULL OR (isfinite(revoked_at)
    AND revoked_at >= TIMESTAMPTZ '0001-01-01 00:00:00+00'
    AND revoked_at < TIMESTAMPTZ '10000-01-01 00:00:00+00')),
  PRIMARY KEY (tenant_id, actor_type, actor_id, model_id, model_version),
  FOREIGN KEY (tenant_id, actor_type, actor_id)
    REFERENCES model_use_grant_locks(tenant_id, actor_type, actor_id),
  FOREIGN KEY (tenant_id, model_id, model_version)
    REFERENCES model_registry_versions(tenant_id, id, version)
);

-- Retain identities permanently; regrant is an explicit update of an existing row.
CREATE FUNCTION guard_model_use_grant_identity() RETURNS trigger
LANGUAGE plpgsql SET search_path TO pg_catalog AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'model use grant identities cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF TG_TABLE_NAME = 'model_use_grants' THEN
    IF (NEW.tenant_id, NEW.actor_type, NEW.actor_id, NEW.model_id, NEW.model_version)
       IS DISTINCT FROM (OLD.tenant_id, OLD.actor_type, OLD.actor_id, OLD.model_id, OLD.model_version) THEN
      RAISE EXCEPTION 'model use grant identity is immutable' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF (NEW.tenant_id, NEW.actor_type, NEW.actor_id)
       IS DISTINCT FROM (OLD.tenant_id, OLD.actor_type, OLD.actor_id) THEN
      RAISE EXCEPTION 'model use grant lock identity is immutable' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE FUNCTION guard_model_use_grant_truncate() RETURNS trigger
LANGUAGE plpgsql SET search_path TO pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'model use grant identities cannot be truncated' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER model_use_grant_locks_identity BEFORE UPDATE OR DELETE ON model_use_grant_locks
FOR EACH ROW EXECUTE FUNCTION guard_model_use_grant_identity();
CREATE TRIGGER model_use_grants_identity BEFORE UPDATE OR DELETE ON model_use_grants
FOR EACH ROW EXECUTE FUNCTION guard_model_use_grant_identity();
CREATE TRIGGER model_use_grant_locks_no_truncate BEFORE TRUNCATE ON model_use_grant_locks
FOR EACH STATEMENT EXECUTE FUNCTION guard_model_use_grant_truncate();
CREATE TRIGGER model_use_grants_no_truncate BEFORE TRUNCATE ON model_use_grants
FOR EACH STATEMENT EXECUTE FUNCTION guard_model_use_grant_truncate();

DO $$
DECLARE
  table_name text;
  tenant_predicate text := format('tenant_id = %I.tenant_context_id()', current_schema());
BEGIN
  FOREACH table_name IN ARRAY ARRAY['model_use_grant_locks', 'model_use_grants'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('CREATE POLICY ctr_tenant_access ON %I AS PERMISSIVE FOR ALL TO PUBLIC USING (%s) WITH CHECK (%s)', table_name, tenant_predicate, tenant_predicate);
    EXECUTE format('CREATE POLICY ctr_tenant_guard ON %I AS RESTRICTIVE FOR ALL TO PUBLIC USING (%s) WITH CHECK (%s)', table_name, tenant_predicate, tenant_predicate);
  END LOOP;
END;
$$;
