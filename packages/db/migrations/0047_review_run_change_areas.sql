-- One immutable changed-area classification per review run, derived by the
-- server from the run's own commit snapshot (CTR-E07-F04-T01). The area taxonomy
-- is the ctr-areas-v1 replacement-contract derivation, not imported Spec v1.2 §7.
CREATE TABLE review_run_change_areas (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  review_run_id uuid NOT NULL,
  snapshot_id uuid NOT NULL,
  head_sha text NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  taxonomy_version text NOT NULL CHECK (taxonomy_version ~ '^ctr-areas-v[1-9][0-9]*$'),
  classification jsonb NOT NULL CHECK (jsonb_typeof(classification) = 'object'),
  classification_digest text NOT NULL CHECK (classification_digest ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, review_run_id),
  FOREIGN KEY (review_run_id, snapshot_id, head_sha, tenant_id)
    REFERENCES review_runs (id, commit_snapshot_id, head_sha, tenant_id) ON DELETE RESTRICT,
  CHECK (classification->>'taxonomyVersion' IS NOT NULL
    AND classification->>'taxonomyVersion' = taxonomy_version),
  CHECK (jsonb_typeof(classification->'files') = 'array'),
  CHECK (jsonb_typeof(classification->'areas') = 'array'),
  CHECK (octet_length(classification::text) <= 8388608)
);

CREATE FUNCTION prevent_review_run_change_area_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'review run change areas are immutable' USING ERRCODE = '23514';
END $$;
CREATE TRIGGER review_run_change_areas_immutable
  BEFORE UPDATE OR DELETE ON review_run_change_areas
  FOR EACH ROW EXECUTE FUNCTION prevent_review_run_change_area_mutation();
CREATE TRIGGER review_run_change_areas_prevent_truncate
  BEFORE TRUNCATE ON review_run_change_areas
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_review_run_change_area_mutation();

ALTER TABLE review_run_change_areas ENABLE ROW LEVEL SECURITY;
ALTER TABLE review_run_change_areas FORCE ROW LEVEL SECURITY;
CREATE POLICY ctr_tenant_access ON review_run_change_areas AS PERMISSIVE FOR ALL TO PUBLIC
  USING (tenant_id = tenant_context_id()) WITH CHECK (tenant_id = tenant_context_id());
CREATE POLICY ctr_tenant_guard ON review_run_change_areas AS RESTRICTIVE FOR ALL TO PUBLIC
  USING (tenant_id = tenant_context_id()) WITH CHECK (tenant_id = tenant_context_id());
