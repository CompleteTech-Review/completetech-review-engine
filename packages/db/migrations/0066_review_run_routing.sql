-- One immutable approved routing decision bound to the exact review input.
CREATE TABLE review_run_routing (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  review_run_id uuid NOT NULL,
  snapshot_id uuid NOT NULL,
  head_sha text NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  input_digest text NOT NULL CHECK (input_digest ~ '^[0-9a-f]{64}$'),
  floor_depth integer NOT NULL CHECK (floor_depth >= 0),
  model_id uuid NOT NULL,
  model_version integer NOT NULL CHECK (model_version > 0),
  decision jsonb NOT NULL CHECK (jsonb_typeof(decision) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, review_run_id),
  FOREIGN KEY (review_run_id, snapshot_id, head_sha, tenant_id)
    REFERENCES review_runs (id, commit_snapshot_id, head_sha, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, model_id, model_version)
    REFERENCES model_registry_versions (tenant_id, id, version) ON DELETE RESTRICT,
  CHECK (octet_length(decision::text) <= 65536),
  CHECK ((jsonb_typeof(decision->'tableVersion') = 'string'
    AND length(decision->>'tableVersion') > 0
    AND jsonb_typeof(decision->'mandatoryAgents') = 'array'
    AND jsonb_typeof(decision->'selectedAgents') = 'array'
    AND (decision->'selectedAgents') @> (decision->'mandatoryAgents')) IS TRUE),
  CHECK ((jsonb_typeof(decision->'justification') = 'string'
    AND octet_length(decision->>'justification') BETWEEN 1 AND 4096
    AND decision->>'justification' ~ '[^[:space:]]') IS TRUE),
  CHECK ((jsonb_typeof(decision->'depth') = 'number'
    AND (decision->>'depth')::numeric BETWEEN floor_depth AND 9007199254740991
    AND trunc((decision->>'depth')::numeric) = (decision->>'depth')::numeric) IS TRUE)
);

CREATE FUNCTION prevent_review_run_routing_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'review run routing is immutable' USING ERRCODE = '23514';
END $$;
CREATE TRIGGER review_run_routing_immutable BEFORE UPDATE OR DELETE ON review_run_routing
  FOR EACH ROW EXECUTE FUNCTION prevent_review_run_routing_mutation();
CREATE TRIGGER review_run_routing_prevent_truncate BEFORE TRUNCATE ON review_run_routing
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_review_run_routing_mutation();
ALTER TABLE review_run_routing ENABLE ROW LEVEL SECURITY;
ALTER TABLE review_run_routing FORCE ROW LEVEL SECURITY;
CREATE POLICY ctr_tenant_access ON review_run_routing AS PERMISSIVE FOR ALL TO PUBLIC
  USING (tenant_id = tenant_context_id()) WITH CHECK (tenant_id = tenant_context_id());
CREATE POLICY ctr_tenant_guard ON review_run_routing AS RESTRICTIVE FOR ALL TO PUBLIC
  USING (tenant_id = tenant_context_id()) WITH CHECK (tenant_id = tenant_context_id());
