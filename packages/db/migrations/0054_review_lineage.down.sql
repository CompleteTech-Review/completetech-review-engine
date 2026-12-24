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
DROP TABLE tool_executions;
DROP TABLE context_snapshots;
DROP FUNCTION prevent_review_lineage_mutation();
DROP FUNCTION require_prior_context_parent();
ALTER TABLE evidence_artifacts DROP CONSTRAINT evidence_artifacts_lineage_key;
