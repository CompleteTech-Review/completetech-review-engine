-- Dropping any committed marker would lose the permanent immutability guarantee.
-- Serialize with binders before checking, including ones currently in flight.
LOCK TABLE review_run_agents, model_invocations, agent_manifests IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM agent_manifest_retention) THEN
    RAISE EXCEPTION 'cannot remove manifest retention with retained history';
  END IF;
END;
$$;
DROP TRIGGER review_run_agents_no_duplicate_binding ON review_run_agents;
DROP TRIGGER model_invocations_retain_manifest_after ON model_invocations;
DROP TRIGGER model_invocations_retain_manifest ON model_invocations;
DROP TRIGGER review_run_agents_retain_manifest_after ON review_run_agents;
DROP TRIGGER review_run_agents_retain_manifest ON review_run_agents;
DROP TRIGGER agent_manifests_immutable_when_retained ON agent_manifests;
DROP FUNCTION reject_duplicate_run_agent_binding();
DROP FUNCTION retain_run_agent_manifest();
DROP FUNCTION prevent_retained_agent_manifest_mutation();
DROP TABLE agent_manifest_retention;
DROP FUNCTION prevent_agent_manifest_retention_mutation();
