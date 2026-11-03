-- 0003: policy versions and repository configuration snapshots.
-- Policy versions are append-only once a review run references them; configuration
-- snapshots record the base branch and SHA the policy was read from.

CREATE TABLE policy_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  scope text NOT NULL
    CHECK (scope IN ('platform', 'organization', 'repository', 'workflow', 'agent', 'request')),
  repository_id uuid,
  version integer NOT NULL CHECK (version > 0),
  document jsonb NOT NULL,
  checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),
  created_by text NOT NULL CHECK (length(created_by) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (tenant_id, scope, repository_id, version),
  UNIQUE (id, tenant_id),
  CHECK (
    (scope = 'repository' AND repository_id IS NOT NULL)
    OR (scope <> 'repository' AND repository_id IS NULL)
  ),
  FOREIGN KEY (repository_id, tenant_id)
    REFERENCES repositories (id, tenant_id) ON DELETE RESTRICT
);

CREATE TABLE repository_config_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  repository_id uuid NOT NULL,
  source_branch text NOT NULL CHECK (length(source_branch) > 0),
  source_sha text NOT NULL CHECK (source_sha ~ '^[0-9a-f]{40}$'),
  document jsonb NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, repository_id, source_branch, source_sha),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (repository_id, tenant_id)
    REFERENCES repositories (id, tenant_id) ON DELETE CASCADE
);

ALTER TABLE review_runs
  ADD COLUMN policy_version_id uuid,
  ADD CONSTRAINT review_runs_policy_version_fk
    FOREIGN KEY (policy_version_id, tenant_id)
    REFERENCES policy_versions (id, tenant_id) ON DELETE RESTRICT;

CREATE OR REPLACE FUNCTION prevent_referenced_policy_version_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  referenced boolean;
BEGIN
  EXECUTE format(
    'SELECT EXISTS (SELECT 1 FROM %I.review_runs WHERE policy_version_id = $1)',
    TG_TABLE_SCHEMA
  ) INTO referenced USING OLD.id;

  IF referenced THEN
    RAISE EXCEPTION 'policy version % is referenced by a review run and is immutable', OLD.id;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER policy_versions_immutable_when_referenced
  BEFORE UPDATE OR DELETE ON policy_versions
  FOR EACH ROW
  EXECUTE FUNCTION prevent_referenced_policy_version_mutation();

CREATE OR REPLACE FUNCTION enforce_review_run_policy_scope()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  policy_scope text;
  policy_repository_id uuid;
BEGIN
  IF NEW.policy_version_id IS NULL THEN
    RETURN NEW;
  END IF;

  EXECUTE format(
    'SELECT scope, repository_id FROM %I.policy_versions WHERE id = $1',
    TG_TABLE_SCHEMA
  ) INTO policy_scope, policy_repository_id USING NEW.policy_version_id;

  IF policy_scope = 'repository'
     AND policy_repository_id IS DISTINCT FROM NEW.repository_id THEN
    RAISE EXCEPTION
      'policy version % is scoped to repository %, not %',
      NEW.policy_version_id,
      policy_repository_id,
      NEW.repository_id;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER review_runs_policy_scope
  BEFORE INSERT OR UPDATE OF policy_version_id, repository_id ON review_runs
  FOR EACH ROW
  EXECUTE FUNCTION enforce_review_run_policy_scope();

CREATE INDEX policy_versions_tenant_scope_idx
  ON policy_versions (tenant_id, scope, created_at);
CREATE INDEX policy_versions_tenant_repository_idx
  ON policy_versions (tenant_id, repository_id, version);
CREATE INDEX repository_config_snapshots_tenant_repository_idx
  ON repository_config_snapshots (tenant_id, repository_id, captured_at);
CREATE INDEX review_runs_tenant_policy_version_idx
  ON review_runs (tenant_id, policy_version_id);
