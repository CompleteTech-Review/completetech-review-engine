-- Recorded references do not claim execution by the fixed mock runner.
ALTER TABLE eval_runs DROP CONSTRAINT eval_runs_configuration_check1;
ALTER TABLE eval_runs DROP CONSTRAINT eval_runs_runtime_provenance_check1;
ALTER TABLE eval_runs ADD CONSTRAINT eval_runs_configuration_reference_check CHECK ((
  (configuration->>'mode' = 'mock-default-v1'
    AND configuration->>'agent' = 'mock-reviewer'
    AND configuration->>'agentVersion' = '1.0.0'
    AND configuration->>'model' = 'ctr-mock/heuristic-v1'
    AND configuration->>'preset' = 'default'
    AND runtime_provenance->>'runnerVersion' = 'ctr-eval/mock-default-v1')
  OR
  (configuration->>'mode' = 'recorded-reference-v1'
    AND runtime_provenance->>'runnerVersion' = 'ctr-eval/recorded-reference-v1'
    AND configuration ?& ARRAY['mode','agent','agentVersion','preset','presetVersion','model','modelVersion','perCaseTimeoutMs','totalTimeoutMs']
    AND configuration - ARRAY['mode','agent','agentVersion','preset','presetVersion','model','modelVersion','perCaseTimeoutMs','totalTimeoutMs'] = '{}'::jsonb
    AND jsonb_typeof(configuration->'agent') = 'string' AND configuration->>'agent' ~ '^[A-Za-z0-9][A-Za-z0-9_./-]{0,127}$'
    AND jsonb_typeof(configuration->'agentVersion') = 'string' AND configuration->>'agentVersion' ~ '^[A-Za-z0-9][A-Za-z0-9_./-]{0,127}$'
    AND jsonb_typeof(configuration->'preset') = 'string' AND configuration->>'preset' ~ '^[A-Za-z0-9][A-Za-z0-9_./-]{0,127}$'
    AND jsonb_typeof(configuration->'presetVersion') = 'string' AND configuration->>'presetVersion' ~ '^[A-Za-z0-9][A-Za-z0-9_./-]{0,127}$'
    AND jsonb_typeof(configuration->'model') = 'string' AND configuration->>'model' ~ '^[A-Za-z0-9][A-Za-z0-9_./-]{0,127}$'
    AND jsonb_typeof(configuration->'modelVersion') = 'string' AND configuration->>'modelVersion' ~ '^[A-Za-z0-9][A-Za-z0-9_./-]{0,127}$'
    AND jsonb_typeof(configuration->'perCaseTimeoutMs') = 'number'
    AND (configuration->>'perCaseTimeoutMs')::numeric BETWEEN 1 AND 10000
    AND trunc((configuration->>'perCaseTimeoutMs')::numeric) = (configuration->>'perCaseTimeoutMs')::numeric
    AND jsonb_typeof(configuration->'totalTimeoutMs') = 'number'
    AND (configuration->>'totalTimeoutMs')::numeric BETWEEN 1 AND 60000
    AND trunc((configuration->>'totalTimeoutMs')::numeric) = (configuration->>'totalTimeoutMs')::numeric)
) IS TRUE);
