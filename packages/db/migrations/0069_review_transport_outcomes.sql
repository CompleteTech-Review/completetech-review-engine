-- Transport is not execution evidence and never creates a usage receipt.
-- The non-null Temporal pin can only reference a started handoff.
ALTER TABLE review_workflow_handoffs ADD CONSTRAINT review_workflow_handoff_transport_pin
  UNIQUE (run_id, tenant_id, temporal_run_id);
CREATE TABLE review_transport_outcomes (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  review_run_id uuid NOT NULL,
  temporal_run_id uuid NOT NULL,
  transport_status text NOT NULL CHECK (transport_status IN ('completed','failed','cancelled','timed_out','terminated')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, review_run_id),
  FOREIGN KEY (review_run_id, tenant_id, temporal_run_id) REFERENCES review_workflow_handoffs(run_id, tenant_id, temporal_run_id) ON DELETE RESTRICT
);
ALTER TABLE review_transport_outcomes ENABLE ROW LEVEL SECURITY;
ALTER TABLE review_transport_outcomes FORCE ROW LEVEL SECURITY;
CREATE POLICY ctr_tenant_access ON review_transport_outcomes AS PERMISSIVE FOR ALL TO PUBLIC
  USING (tenant_id = tenant_context_id()) WITH CHECK (tenant_id = tenant_context_id());
CREATE POLICY ctr_tenant_guard ON review_transport_outcomes AS RESTRICTIVE FOR ALL TO PUBLIC
  USING (tenant_id = tenant_context_id()) WITH CHECK (tenant_id = tenant_context_id());
CREATE FUNCTION prevent_review_transport_outcome_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'review transport outcomes are immutable' USING ERRCODE='23514';
END $$;
CREATE TRIGGER review_transport_outcome_immutable BEFORE UPDATE OR DELETE ON review_transport_outcomes
  FOR EACH ROW EXECUTE FUNCTION prevent_review_transport_outcome_mutation();
CREATE TRIGGER review_transport_outcome_prevent_truncate BEFORE TRUNCATE ON review_transport_outcomes
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_review_transport_outcome_mutation();
