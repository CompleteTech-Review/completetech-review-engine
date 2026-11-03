-- 0016: tighten publication scope targets and add the parent-run override index.
-- A scope names exactly one target column. Contextual columns that do not belong to the
-- selected scope must be null so a row cannot carry two conflicting targets.

ALTER TABLE suppressions
  ADD CONSTRAINT suppressions_scope_targets_null_check
  CHECK (
    (scope = 'finding' AND repository_id IS NULL AND fingerprint IS NULL AND rule_key IS NULL)
    OR (scope = 'fingerprint' AND repository_id IS NULL AND finding_id IS NULL AND rule_key IS NULL)
    OR (scope = 'rule' AND repository_id IS NULL AND finding_id IS NULL AND fingerprint IS NULL)
    OR (scope = 'repository' AND finding_id IS NULL AND fingerprint IS NULL AND rule_key IS NULL)
  );

ALTER TABLE overrides
  ADD CONSTRAINT overrides_scope_targets_null_check
  CHECK (
    (scope = 'finding' AND rule_key IS NULL AND repository_id IS NULL AND policy_ref IS NULL)
    OR (scope = 'rule' AND repository_id IS NULL AND policy_ref IS NULL)
    OR (scope = 'repository' AND rule_key IS NULL AND policy_ref IS NULL)
    OR (scope = 'policy' AND rule_key IS NULL AND repository_id IS NULL)
  );

CREATE INDEX overrides_tenant_run_idx
  ON overrides (tenant_id, review_run_id);
