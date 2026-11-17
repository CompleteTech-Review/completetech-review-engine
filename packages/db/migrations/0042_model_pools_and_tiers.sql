-- Metadata only. Neither membership nor a tier mapping authorizes invocation.
CREATE TABLE allowed_model_pool_versions (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  member_count integer NOT NULL CHECK (member_count BETWEEN 1 AND 128),
  PRIMARY KEY (tenant_id, id, version)
);
CREATE TABLE allowed_model_pool_members (
  tenant_id uuid NOT NULL,
  pool_id uuid NOT NULL,
  pool_version integer NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal BETWEEN 0 AND 127),
  model_id uuid NOT NULL,
  model_version integer NOT NULL,
  PRIMARY KEY (tenant_id, pool_id, pool_version, ordinal),
  UNIQUE (tenant_id, pool_id, pool_version, model_id, model_version),
  FOREIGN KEY (tenant_id, pool_id, pool_version)
    REFERENCES allowed_model_pool_versions(tenant_id, id, version) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, model_id, model_version)
    REFERENCES model_registry_versions(tenant_id, id, version)
);
CREATE TABLE tier_mapping_versions (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  tier_key text NOT NULL CHECK (tier_key ~ '^[a-z0-9][a-z0-9._/-]{0,63}$'),
  pool_id uuid NOT NULL,
  pool_version integer NOT NULL,
  PRIMARY KEY (tenant_id, id, version),
  FOREIGN KEY (tenant_id, pool_id, pool_version)
    REFERENCES allowed_model_pool_versions(tenant_id, id, version)
);
-- Deferred checks seal a complete, contiguous membership in the creation transaction.
-- Once all ordinals are occupied, immutable rows and unique ordinals prevent additions.
CREATE FUNCTION check_pool_membership() RETURNS trigger LANGUAGE plpgsql SET search_path TO pg_catalog AS $$
DECLARE expected integer;
DECLARE actual integer;
BEGIN
  IF TG_TABLE_NAME = 'allowed_model_pool_versions' THEN
    expected := NEW.member_count;
    EXECUTE format('SELECT count(*) FROM %I.allowed_model_pool_members WHERE tenant_id = $1 AND pool_id = $2 AND pool_version = $3 AND ordinal < $4', TG_TABLE_SCHEMA)
      INTO actual USING NEW.tenant_id, NEW.id, NEW.version, expected;
    IF actual <> expected THEN
      RAISE EXCEPTION 'pool membership incomplete' USING ERRCODE = '23514';
    END IF;
  ELSE
    EXECUTE format('SELECT member_count FROM %I.allowed_model_pool_versions WHERE tenant_id = $1 AND id = $2 AND version = $3', TG_TABLE_SCHEMA)
      INTO expected USING NEW.tenant_id, NEW.pool_id, NEW.pool_version;
    IF expected IS NULL OR NEW.ordinal >= expected THEN
      RAISE EXCEPTION 'pool member ordinal outside definition' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pool_definition_complete AFTER INSERT ON allowed_model_pool_versions
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_pool_membership();
CREATE CONSTRAINT TRIGGER pool_member_in_range AFTER INSERT ON allowed_model_pool_members
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_pool_membership();
DO $$
DECLARE t text;
DECLARE predicate text := format('tenant_id = %I.tenant_context_id()', current_schema());
BEGIN
  FOREACH t IN ARRAY ARRAY['allowed_model_pool_versions', 'allowed_model_pool_members', 'tier_mapping_versions'] LOOP
    EXECUTE format('CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION guard_registry_version_immutability()', t);
    EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION guard_registry_truncate()', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY ctr_tenant_access ON %I AS PERMISSIVE FOR ALL TO PUBLIC USING (%s) WITH CHECK (%s)', t, predicate, predicate);
    EXECUTE format('CREATE POLICY ctr_tenant_guard ON %I AS RESTRICTIVE FOR ALL TO PUBLIC USING (%s) WITH CHECK (%s)', t, predicate, predicate);
  END LOOP;
END $$;
