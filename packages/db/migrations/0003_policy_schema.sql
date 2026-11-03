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

CREATE INDEX policy_versions_tenant_scope_idx
  ON policy_versions (tenant_id, scope, created_at);
CREATE INDEX policy_versions_tenant_repository_idx
  ON policy_versions (tenant_id, repository_id, version);
CREATE INDEX repository_config_snapshots_tenant_repository_idx
  ON repository_config_snapshots (tenant_id, repository_id, captured_at);
CREATE INDEX review_runs_tenant_policy_version_idx
  ON review_runs (tenant_id, policy_version_id);
