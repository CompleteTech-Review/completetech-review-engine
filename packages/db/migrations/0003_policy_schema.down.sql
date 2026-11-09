DROP TRIGGER review_runs_policy_scope ON review_runs;
DROP FUNCTION enforce_review_run_policy_scope();
ALTER TABLE review_runs DROP COLUMN policy_version_id;
DROP TABLE repository_config_snapshots;
DROP TABLE policy_versions;
DROP FUNCTION prevent_referenced_policy_version_mutation();
