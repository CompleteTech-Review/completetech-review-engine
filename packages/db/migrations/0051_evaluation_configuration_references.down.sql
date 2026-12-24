-- Retained non-mock evidence cannot be represented by the prior constraints.
ALTER TABLE eval_runs NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM eval_runs WHERE configuration->>'mode' IS DISTINCT FROM 'mock-default-v1') THEN
    RAISE EXCEPTION 'retained evaluation configuration references prevent downgrade' USING ERRCODE='55000';
  END IF;
END;
$$;
ALTER TABLE eval_runs FORCE ROW LEVEL SECURITY;
ALTER TABLE eval_runs DROP CONSTRAINT eval_runs_configuration_reference_check;
ALTER TABLE eval_runs ADD CONSTRAINT eval_runs_configuration_check1 CHECK ((configuration->>'mode' = 'mock-default-v1' AND configuration->>'agent' = 'mock-reviewer'
  AND configuration->>'agentVersion' = '1.0.0' AND configuration->>'model' = 'ctr-mock/heuristic-v1'
  AND configuration->>'preset' = 'default') IS TRUE);
ALTER TABLE eval_runs ADD CONSTRAINT eval_runs_runtime_provenance_check1 CHECK ((runtime_provenance->>'runnerVersion' = 'ctr-eval/mock-default-v1') IS TRUE);
