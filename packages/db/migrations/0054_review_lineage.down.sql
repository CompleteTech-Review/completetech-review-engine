-- The owner must see all tenants and must lock out writers during the check.
LOCK TABLE context_snapshots, tool_executions, model_invocation_lineage IN ACCESS EXCLUSIVE MODE;
ALTER TABLE context_snapshots NO FORCE ROW LEVEL SECURITY;
ALTER TABLE tool_executions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE model_invocation_lineage NO FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM context_snapshots) OR EXISTS (SELECT 1 FROM tool_executions)
    OR EXISTS (SELECT 1 FROM model_invocation_lineage) THEN
    RAISE EXCEPTION 'cannot discard retained review lineage' USING ERRCODE = '23514';
  END IF;
END $$;
DROP TABLE model_invocation_lineage;
DROP FUNCTION validate_lineage_invocation();
DROP TRIGGER model_invocations_accounting_guard ON model_invocations;
DROP FUNCTION guard_invocation_accounting();
ALTER TABLE usage_reservations DROP CONSTRAINT usage_reservations_lineage_key;
DROP TABLE tool_executions;
DROP TABLE context_snapshots;
DROP FUNCTION prevent_review_lineage_mutation();
DROP FUNCTION require_prior_context_parent();
DROP FUNCTION capture_context_run_identity();
ALTER TABLE review_runs DROP CONSTRAINT review_runs_lineage_identity_key;
ALTER TABLE pull_requests DROP CONSTRAINT pull_requests_lineage_identity_key;
ALTER TABLE evidence_artifacts DROP CONSTRAINT evidence_artifacts_lineage_key;
