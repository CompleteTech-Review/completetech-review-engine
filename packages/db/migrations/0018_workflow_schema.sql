-- 0018: tenant-scoped workflow templates, immutable versions and node-typed stages.
-- A version and its stages are immutable from insert. This is stricter than the
-- "immutable once a run starts" requirement: no editing window exists at all, so a run
-- can always pin exactly the definition it executed. Stages are inserted immediately
-- after their version and become immutable with it.

CREATE TABLE workflow_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  name text NOT NULL CHECK (length(name) > 0),
  description text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, slug),
  UNIQUE (id, tenant_id)
);

CREATE TABLE workflow_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  template_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  document jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object'),
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, template_id, version),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (template_id, tenant_id)
    REFERENCES workflow_templates (id, tenant_id) ON DELETE RESTRICT
);

CREATE TABLE workflow_stages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  workflow_version_id uuid NOT NULL,
  stage_key text NOT NULL CHECK (length(stage_key) > 0),
  node_type text NOT NULL
    CHECK (
      node_type IN (
        'trigger',
        'routing',
        'shared_scanner',
        'specialist_agent',
        'model_turn',
        'context_transform',
        'parallel_branch',
        'consensus',
        'arbitrator',
        'budget',
        'human',
        'publisher',
        're_review',
        'finish'
      )
    ),
  ordinal integer NOT NULL CHECK (ordinal > 0),
  config jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(config) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workflow_version_id, stage_key),
  UNIQUE (tenant_id, workflow_version_id, ordinal),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (workflow_version_id, tenant_id)
    REFERENCES workflow_versions (id, tenant_id) ON DELETE RESTRICT
);

CREATE OR REPLACE FUNCTION prevent_workflow_version_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'workflow versions are immutable';
END;
$$;

CREATE TRIGGER workflow_versions_immutable
  BEFORE UPDATE OR DELETE ON workflow_versions
  FOR EACH ROW
  EXECUTE FUNCTION prevent_workflow_version_mutation();

CREATE TRIGGER workflow_versions_prevent_truncate
  BEFORE TRUNCATE ON workflow_versions
  FOR EACH STATEMENT
  EXECUTE FUNCTION prevent_workflow_version_mutation();

CREATE OR REPLACE FUNCTION prevent_workflow_stage_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'workflow stages are immutable';
END;
$$;

CREATE TRIGGER workflow_stages_immutable
  BEFORE UPDATE OR DELETE ON workflow_stages
  FOR EACH ROW
  EXECUTE FUNCTION prevent_workflow_stage_mutation();

CREATE TRIGGER workflow_stages_prevent_truncate
  BEFORE TRUNCATE ON workflow_stages
  FOR EACH STATEMENT
  EXECUTE FUNCTION prevent_workflow_stage_mutation();
