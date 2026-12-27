-- Explicit fallback order is metadata and does not authorize invocation.
CREATE TABLE model_fallback_list_versions (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  member_count integer NOT NULL CHECK (member_count BETWEEN 1 AND 128),
  PRIMARY KEY (tenant_id, id, version)
);
CREATE TABLE model_fallback_list_members (
  tenant_id uuid NOT NULL,
  list_id uuid NOT NULL,
  list_version integer NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal BETWEEN 0 AND 127),
  model_id uuid NOT NULL,
  model_version integer NOT NULL,
  PRIMARY KEY (tenant_id, list_id, list_version, ordinal),
  UNIQUE (tenant_id, list_id, list_version, model_id, model_version),
  FOREIGN KEY (tenant_id, list_id, list_version)
    REFERENCES model_fallback_list_versions(tenant_id, id, version) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, model_id, model_version)
    REFERENCES model_registry_versions(tenant_id, id, version)
);
-- Deferred checks seal a complete, contiguous membership in the creation transaction.
-- Once all ordinals are occupied, immutable rows and unique ordinals prevent additions.
CREATE FUNCTION check_fallback_membership() RETURNS trigger LANGUAGE plpgsql SET search_path TO pg_catalog AS $$
DECLARE expected integer;
DECLARE actual integer;
BEGIN
  IF TG_TABLE_NAME = 'model_fallback_list_versions' THEN
    expected := NEW.member_count;
    EXECUTE format('SELECT count(*) FROM %I.model_fallback_list_members WHERE tenant_id = $1 AND list_id = $2 AND list_version = $3 AND ordinal < $4', TG_TABLE_SCHEMA)
      INTO actual USING NEW.tenant_id, NEW.id, NEW.version, expected;
    IF actual <> expected THEN
      RAISE EXCEPTION 'fallback membership incomplete' USING ERRCODE = '23514';
    END IF;
  ELSE
    EXECUTE format('SELECT member_count FROM %I.model_fallback_list_versions WHERE tenant_id = $1 AND id = $2 AND version = $3', TG_TABLE_SCHEMA)
      INTO expected USING NEW.tenant_id, NEW.list_id, NEW.list_version;
    IF expected IS NULL OR NEW.ordinal >= expected THEN
      RAISE EXCEPTION 'fallback member ordinal outside definition' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER fallback_definition_complete AFTER INSERT ON model_fallback_list_versions
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_fallback_membership();
CREATE CONSTRAINT TRIGGER fallback_member_in_range AFTER INSERT ON model_fallback_list_members
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_fallback_membership();
DO $$
DECLARE t text;
DECLARE predicate text := format('tenant_id = %I.tenant_context_id()', current_schema());
BEGIN
  FOREACH t IN ARRAY ARRAY['model_fallback_list_versions', 'model_fallback_list_members'] LOOP
    EXECUTE format('CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION guard_registry_version_immutability()', t);
    EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION guard_registry_truncate()', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY ctr_tenant_access ON %I AS PERMISSIVE FOR ALL TO PUBLIC USING (%s) WITH CHECK (%s)', t, predicate, predicate);
    EXECUTE format('CREATE POLICY ctr_tenant_guard ON %I AS RESTRICTIVE FOR ALL TO PUBLIC USING (%s) WITH CHECK (%s)', t, predicate, predicate);
  END LOOP;
END $$;
