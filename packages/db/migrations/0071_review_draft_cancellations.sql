-- Retain the verified cancellation intent before contacting Temporal.
CREATE TABLE review_draft_cancellations (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  review_run_id uuid NOT NULL,
  -- A committed start may still be awaiting a verified Temporal response.
  -- Its canonical handoff can only acquire one immutable execution pin.
  temporal_run_id uuid,
  reference_id uuid NOT NULL,
  app_namespace text NOT NULL DEFAULT 'review' CHECK (app_namespace = 'review'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, review_run_id),
  FOREIGN KEY (review_run_id, tenant_id) REFERENCES review_workflow_handoffs(run_id, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (review_run_id, tenant_id, temporal_run_id) REFERENCES review_workflow_handoffs(run_id, tenant_id, temporal_run_id) ON DELETE RESTRICT,
  FOREIGN KEY (reference_id, tenant_id, app_namespace) REFERENCES webhook_outbox(id, tenant_id, app_namespace) ON DELETE RESTRICT
);
CREATE INDEX review_draft_cancellations_reference_idx ON review_draft_cancellations (tenant_id, reference_id);
REVOKE ALL ON review_draft_cancellations FROM PUBLIC;
ALTER TABLE review_draft_cancellations ENABLE ROW LEVEL SECURITY;
ALTER TABLE review_draft_cancellations FORCE ROW LEVEL SECURITY;
CREATE POLICY ctr_tenant_access ON review_draft_cancellations AS PERMISSIVE FOR ALL TO PUBLIC
  USING (tenant_id = tenant_context_id()) WITH CHECK (tenant_id = tenant_context_id());
CREATE POLICY ctr_tenant_guard ON review_draft_cancellations AS RESTRICTIVE FOR ALL TO PUBLIC
  USING (tenant_id = tenant_context_id()) WITH CHECK (tenant_id = tenant_context_id());
CREATE FUNCTION prevent_review_draft_cancellation_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'review draft cancellations are immutable' USING ERRCODE='23514';
END $$;
REVOKE ALL ON FUNCTION prevent_review_draft_cancellation_mutation() FROM PUBLIC;
CREATE TRIGGER review_draft_cancellation_immutable BEFORE UPDATE OR DELETE ON review_draft_cancellations
  FOR EACH ROW EXECUTE FUNCTION prevent_review_draft_cancellation_mutation();
CREATE TRIGGER review_draft_cancellation_prevent_truncate BEFORE TRUNCATE ON review_draft_cancellations
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_review_draft_cancellation_mutation();
