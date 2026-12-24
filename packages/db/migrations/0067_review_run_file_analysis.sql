-- One immutable analysis bound to the exact admitted review input.
CREATE TABLE review_run_file_analysis (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  review_run_id uuid NOT NULL,
  snapshot_id uuid NOT NULL,
  head_sha text NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  input_digest text NOT NULL CHECK (input_digest ~ '^[0-9a-f]{64}$'),
  analysis jsonb NOT NULL CHECK (jsonb_typeof(analysis) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, review_run_id),
  FOREIGN KEY (review_run_id, snapshot_id, head_sha, tenant_id)
    REFERENCES review_runs (id, commit_snapshot_id, head_sha, tenant_id) ON DELETE RESTRICT,
  CHECK (octet_length(analysis::text) <= 8388608)
);
CREATE FUNCTION prevent_review_run_file_analysis_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'review run file analysis is immutable' USING ERRCODE = '23514';
END $$;
CREATE TRIGGER review_run_file_analysis_immutable BEFORE UPDATE OR DELETE ON review_run_file_analysis
  FOR EACH ROW EXECUTE FUNCTION prevent_review_run_file_analysis_mutation();
CREATE TRIGGER review_run_file_analysis_prevent_truncate BEFORE TRUNCATE ON review_run_file_analysis
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_review_run_file_analysis_mutation();
ALTER TABLE review_run_file_analysis ENABLE ROW LEVEL SECURITY;
ALTER TABLE review_run_file_analysis FORCE ROW LEVEL SECURITY;
CREATE POLICY ctr_tenant_access ON review_run_file_analysis AS PERMISSIVE FOR ALL TO PUBLIC
  USING (tenant_id = tenant_context_id()) WITH CHECK (tenant_id = tenant_context_id());
CREATE POLICY ctr_tenant_guard ON review_run_file_analysis AS RESTRICTIVE FOR ALL TO PUBLIC
  USING (tenant_id = tenant_context_id()) WITH CHECK (tenant_id = tenant_context_id());
