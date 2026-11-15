-- One immutable execution receipt for the explicitly configured mock runtime.
-- This retains actual input/configuration/result and sanitized dry-run publication
-- evidence. It is not a live publication or a substitute for normalized finding
-- history, tool provenance, external evidence objects or model registry records.
CREATE TABLE review_execution_evidence (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  review_run_id uuid NOT NULL,
  head_sha text NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  input_digest text NOT NULL CHECK (input_digest ~ '^[0-9a-f]{64}$'),
  configuration_digest text NOT NULL CHECK (configuration_digest ~ '^[0-9a-f]{64}$'),
  evidence_digest text NOT NULL CHECK (evidence_digest ~ '^[0-9a-f]{64}$'),
  input_document jsonb NOT NULL CHECK (jsonb_typeof(input_document) = 'object'),
  configuration jsonb NOT NULL CHECK (jsonb_typeof(configuration) = 'object'),
  outcome jsonb NOT NULL CHECK (jsonb_typeof(outcome) = 'object'),
  execution_status text NOT NULL CHECK (execution_status IN ('completed','failed','cancelled','timed_out','incomplete')),
  decision text NOT NULL CHECK (decision IN ('blocking','non_blocking','incomplete')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, review_run_id),
  FOREIGN KEY (review_run_id, head_sha, tenant_id)
    REFERENCES review_runs (id, head_sha, tenant_id) ON DELETE RESTRICT,
  CHECK (execution_status = 'completed' OR decision = 'incomplete'),
  CHECK (outcome->>'status' IS NOT NULL AND outcome->>'status' = execution_status),
  CHECK (outcome->>'decision' IS NOT NULL AND outcome->>'decision' = decision),
  CHECK (octet_length(input_document::text) <= 20971520),
  CHECK (octet_length(outcome::text) <= 16777216)
);

CREATE FUNCTION prevent_review_execution_evidence_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'review execution evidence is immutable' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER review_execution_evidence_immutable
  BEFORE UPDATE OR DELETE ON review_execution_evidence
  FOR EACH ROW EXECUTE FUNCTION prevent_review_execution_evidence_mutation();
CREATE TRIGGER review_execution_evidence_prevent_truncate
  BEFORE TRUNCATE ON review_execution_evidence
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_review_execution_evidence_mutation();

ALTER TABLE review_execution_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE review_execution_evidence FORCE ROW LEVEL SECURITY;
CREATE POLICY ctr_tenant_access ON review_execution_evidence AS PERMISSIVE FOR ALL TO PUBLIC
  USING (tenant_id = tenant_context_id()) WITH CHECK (tenant_id = tenant_context_id());
CREATE POLICY ctr_tenant_guard ON review_execution_evidence AS RESTRICTIVE FOR ALL TO PUBLIC
  USING (tenant_id = tenant_context_id()) WITH CHECK (tenant_id = tenant_context_id());
