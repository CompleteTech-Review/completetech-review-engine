-- Bounded replacement registry contract; original Product Spec section 9 is not recovered.
-- No credentials, roles, grants, provider approval or live health probe is created.
CREATE TABLE provider_connection_versions (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  provider_id text NOT NULL CHECK (provider_id IN ('mock', 'openai', 'anthropic')),
  endpoint_origin text NOT NULL,
  vault_reference text NOT NULL CHECK (vault_reference ~ '^vault://[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$'),
  provider_fingerprint text GENERATED ALWAYS AS (
    CASE provider_id
      WHEN 'mock' THEN 'sha256:ac8d6c8cbb6a877f3d3be7649d020b136100d04638d5ff730217cc09456f62c5'
      WHEN 'openai' THEN 'sha256:84392f5dd4412341699ad6cbc307253006be5caf398788399bdb0a118799bc8d'
      WHEN 'anthropic' THEN 'sha256:e5822d1f4f4c255c063c9f67678c254b681ea021128537692c0d75d36658c4ec'
    END
  ) STORED NOT NULL,
  PRIMARY KEY (tenant_id, id, version),
  UNIQUE (tenant_id, id, version, provider_fingerprint),
  CHECK ((provider_id = 'mock' AND endpoint_origin = 'mock://local')
    OR (provider_id = 'openai' AND endpoint_origin = 'https://api.openai.com')
    OR (provider_id = 'anthropic' AND endpoint_origin = 'https://api.anthropic.com'))
);

CREATE TABLE provider_connection_states (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  version integer NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  revoked boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, id, version),
  FOREIGN KEY (tenant_id, id, version)
    REFERENCES provider_connection_versions(tenant_id, id, version),
  CHECK (NOT revoked OR NOT enabled)
);

CREATE TABLE model_registry_versions (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  connection_id uuid NOT NULL,
  connection_version integer NOT NULL,
  model_alias text NOT NULL CHECK (length(model_alias) BETWEEN 1 AND 200
    AND model_alias = btrim(model_alias) AND model_alias !~ '[[:cntrl:]]'),
  streaming boolean NOT NULL,
  structured_output boolean NOT NULL,
  context_window integer NOT NULL CHECK (context_window BETWEEN 1 AND 10000000),
  max_output_tokens integer NOT NULL CHECK (max_output_tokens BETWEEN 1 AND 1000000
    AND max_output_tokens <= context_window),
  prompt_compatibility text NOT NULL CHECK (prompt_compatibility IN ('ctr-review/v1', 'plain-text/v1')),
  PRIMARY KEY (tenant_id, id, version),
  FOREIGN KEY (tenant_id, connection_id, connection_version)
    REFERENCES provider_connection_versions(tenant_id, id, version)
);

CREATE TABLE model_registry_states (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  version integer NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  health_status text NOT NULL DEFAULT 'unknown' CHECK (health_status IN ('unknown', 'healthy', 'unhealthy')),
  checked_at timestamptz,
  valid_until timestamptz,
  PRIMARY KEY (tenant_id, id, version),
  FOREIGN KEY (tenant_id, id, version)
    REFERENCES model_registry_versions(tenant_id, id, version),
  CHECK ((health_status = 'unknown' AND checked_at IS NULL AND valid_until IS NULL)
    OR (health_status <> 'unknown' AND checked_at IS NOT NULL AND valid_until IS NOT NULL
      AND valid_until > checked_at AND valid_until <= checked_at + interval '5 minutes'))
);

-- Operator-owned terms evidence. No service or registry administrator may approve
-- provider activation merely by holding table/column DML grants. This table begins empty.
CREATE TABLE provider_activation_reviews (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  connection_id uuid NOT NULL,
  connection_version integer NOT NULL,
  provider_fingerprint text NOT NULL CHECK (provider_fingerprint ~ '^sha256:[a-f0-9]{64}$'),
  contract_version text NOT NULL CHECK (contract_version ~ '^[a-z0-9][a-z0-9._/-]{0,63}$'),
  contract_sha256 text NOT NULL CHECK (contract_sha256 ~ '^sha256:[a-f0-9]{64}$'),
  document_url text NOT NULL CHECK (length(document_url) <= 2048
    AND document_url ~ '^https://[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*(/[A-Za-z0-9._~%/-]*)?$'),
  reviewed_by text NOT NULL CHECK (reviewed_by ~ '^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$'),
  reviewed_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  decision text NOT NULL CHECK (decision IN ('approved', 'rejected')),
  revoked_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, connection_id, connection_version, provider_fingerprint)
    REFERENCES provider_connection_versions(tenant_id, id, version, provider_fingerprint),
  CHECK (expires_at > reviewed_at AND expires_at <= reviewed_at + interval '2160 hours'),
  CHECK (revoked_at IS NULL OR revoked_at >= reviewed_at),
  CHECK (date_trunc('milliseconds',reviewed_at) = reviewed_at
    AND date_trunc('milliseconds',expires_at) = expires_at
    AND (revoked_at IS NULL OR date_trunc('milliseconds',revoked_at) = revoked_at))
);
CREATE INDEX provider_activation_reviews_latest_idx
  ON provider_activation_reviews(tenant_id, connection_id, connection_version, reviewed_at DESC, (decision <> 'approved' OR revoked_at IS NOT NULL) DESC, id DESC);

CREATE FUNCTION guard_provider_activation_reviews() RETURNS trigger
LANGUAGE plpgsql SET search_path TO pg_catalog AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles r JOIN pg_catalog.pg_class c ON c.oid = TG_RELID
    WHERE r.rolname = current_user AND (r.rolsuper OR r.oid = c.relowner)
  ) THEN
    RAISE EXCEPTION 'provider activation evidence requires its actual owner' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'provider activation evidence cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - 'revoked_at') IS DISTINCT FROM (to_jsonb(OLD) - 'revoked_at')
      OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at) THEN
      RAISE EXCEPTION 'provider activation evidence is immutable' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER provider_activation_reviews_owner_guard
BEFORE INSERT OR UPDATE OR DELETE ON provider_activation_reviews
FOR EACH ROW EXECUTE FUNCTION guard_provider_activation_reviews();

-- TRUNCATE bypasses row triggers and RLS, including for the table owner.
CREATE FUNCTION guard_registry_truncate() RETURNS trigger
LANGUAGE plpgsql SET search_path TO pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'registry records cannot be truncated' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER provider_connection_versions_no_truncate BEFORE TRUNCATE ON provider_connection_versions FOR EACH STATEMENT EXECUTE FUNCTION guard_registry_truncate();
CREATE TRIGGER provider_connection_states_no_truncate BEFORE TRUNCATE ON provider_connection_states FOR EACH STATEMENT EXECUTE FUNCTION guard_registry_truncate();
CREATE TRIGGER model_registry_versions_no_truncate BEFORE TRUNCATE ON model_registry_versions FOR EACH STATEMENT EXECUTE FUNCTION guard_registry_truncate();
CREATE TRIGGER model_registry_states_no_truncate BEFORE TRUNCATE ON model_registry_states FOR EACH STATEMENT EXECUTE FUNCTION guard_registry_truncate();
CREATE TRIGGER provider_activation_reviews_no_truncate BEFORE TRUNCATE ON provider_activation_reviews FOR EACH STATEMENT EXECUTE FUNCTION guard_registry_truncate();

CREATE FUNCTION guard_registry_version_immutability() RETURNS trigger
LANGUAGE plpgsql SET search_path TO pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'registry versions are immutable' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER provider_connection_versions_immutable BEFORE UPDATE OR DELETE ON provider_connection_versions
FOR EACH ROW EXECUTE FUNCTION guard_registry_version_immutability();
CREATE TRIGGER model_registry_versions_immutable BEFORE UPDATE OR DELETE ON model_registry_versions
FOR EACH ROW EXECUTE FUNCTION guard_registry_version_immutability();

CREATE FUNCTION guard_registry_connection_revocation() RETURNS trigger
LANGUAGE plpgsql SET search_path TO pg_catalog AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'registry state cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.version) IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.version) THEN
    RAISE EXCEPTION 'registry state identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.revoked AND (NOT NEW.revoked OR NEW.enabled) THEN
    RAISE EXCEPTION 'connection revocation is permanent' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER provider_connection_revocation_permanent BEFORE UPDATE OR DELETE ON provider_connection_states
FOR EACH ROW EXECUTE FUNCTION guard_registry_connection_revocation();

CREATE FUNCTION guard_registry_model_state() RETURNS trigger
LANGUAGE plpgsql SET search_path TO pg_catalog AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'registry state cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.version) IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.version) THEN
    RAISE EXCEPTION 'registry state identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.checked_at IS NOT NULL AND (NEW.checked_at IS NULL OR NEW.checked_at < OLD.checked_at) THEN
    RAISE EXCEPTION 'health observation cannot move backwards' USING ERRCODE = '23514';
  END IF;
  IF NEW.checked_at = OLD.checked_at AND OLD.health_status = 'unhealthy' AND NEW.health_status = 'healthy' THEN
    RAISE EXCEPTION 'unhealthy observation wins ties' USING ERRCODE = '23514';
  END IF;
  IF NEW.checked_at > clock_timestamp() + interval '5 seconds' THEN
    RAISE EXCEPTION 'health observation is in the future' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER model_registry_state_guard BEFORE UPDATE OR DELETE ON model_registry_states
FOR EACH ROW EXECUTE FUNCTION guard_registry_model_state();

DO $$
DECLARE table_name text;
DECLARE tenant_predicate text := format('tenant_id = %I.tenant_context_id()', current_schema());
BEGIN
  FOREACH table_name IN ARRAY ARRAY['provider_connection_versions', 'provider_connection_states', 'model_registry_versions', 'model_registry_states', 'provider_activation_reviews']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('CREATE POLICY ctr_tenant_access ON %I AS PERMISSIVE FOR ALL TO PUBLIC USING (%s) WITH CHECK (%s)',
      table_name, tenant_predicate, tenant_predicate);
    EXECUTE format('CREATE POLICY ctr_tenant_guard ON %I AS RESTRICTIVE FOR ALL TO PUBLIC USING (%s) WITH CHECK (%s)',
      table_name, tenant_predicate, tenant_predicate);
  END LOOP;
END;
$$;
