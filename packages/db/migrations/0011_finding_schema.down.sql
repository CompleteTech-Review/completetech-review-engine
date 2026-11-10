DROP TABLE consensus_decisions;
DROP TABLE resolution_events;
DROP TABLE finding_votes;
DROP TABLE finding_evidence;
DROP TABLE findings;
DROP FUNCTION prevent_finding_identity_mutation();
DROP FUNCTION touch_finding_updated_at();
DROP FUNCTION require_finding_evidence();
DROP FUNCTION prevent_finding_evidence_mutation();
DROP FUNCTION prevent_finding_vote_mutation();
DROP FUNCTION prevent_resolution_event_mutation();
DROP FUNCTION prevent_consensus_decision_mutation();
DROP FUNCTION assign_consensus_revision();
DROP FUNCTION validate_consensus_vote_counts();
DROP INDEX agent_configurations_agent_manifest_idx;
DROP INDEX review_run_agents_agent_manifest_idx;
DROP INDEX fusion_group_members_agent_manifest_idx;
DROP INDEX model_invocations_agent_manifest_idx;
ALTER TABLE review_runs DROP CONSTRAINT review_runs_id_head_sha_tenant_key;
ALTER TABLE review_run_agents DROP CONSTRAINT review_run_agents_id_run_manifest_tenant_key;
ALTER TABLE model_invocations DROP CONSTRAINT model_invocations_id_run_tenant_key;

CREATE OR REPLACE FUNCTION prevent_referenced_agent_manifest_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  referenced boolean;
BEGIN
  EXECUTE format(
    'SELECT EXISTS (
       SELECT 1 FROM %I.review_run_agents WHERE agent_manifest_id = $1
       UNION ALL
       SELECT 1 FROM %I.agent_configurations WHERE agent_manifest_id = $1
       UNION ALL
       SELECT 1 FROM %I.fusion_group_members WHERE agent_manifest_id = $1
     )',
    TG_TABLE_SCHEMA,
    TG_TABLE_SCHEMA,
    TG_TABLE_SCHEMA
  ) INTO referenced USING OLD.id;

  IF referenced THEN
    RAISE EXCEPTION 'agent manifest % is referenced and is immutable', OLD.id;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;
