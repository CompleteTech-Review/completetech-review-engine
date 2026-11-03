-- 0005: versioned agent manifests, tenant/repository configurations, fusion groups
-- and the agents that executed a review run. A manifest is a global catalog row and
-- becomes immutable once any configuration, fusion group or run references it.
CREATE TABLE agent_manifests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL CHECK (key ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
  version text NOT NULL CHECK (version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  name text NOT NULL CHECK (length(name) > 0),
  document jsonb NOT NULL,
  checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),
  created_by text NOT NULL CHECK (length(created_by) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (key, version)
);

CREATE TABLE agent_configurations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  repository_id uuid,
  agent_manifest_id uuid NOT NULL REFERENCES agent_manifests (id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version > 0),
  model_alias text NOT NULL CHECK (length(model_alias) > 0),
  parameters jsonb NOT NULL DEFAULT '{}'::jsonb,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (tenant_id, repository_id, agent_manifest_id, version),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (repository_id, tenant_id)
    REFERENCES repositories (id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE fusion_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  review_run_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, review_run_id, name),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (review_run_id, tenant_id)
    REFERENCES review_runs (id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE fusion_group_members (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  fusion_group_id uuid NOT NULL,
  agent_manifest_id uuid NOT NULL REFERENCES agent_manifests (id) ON DELETE RESTRICT,
  position integer NOT NULL CHECK (position >= 0),
  PRIMARY KEY (tenant_id, fusion_group_id, agent_manifest_id),
  UNIQUE (fusion_group_id, position),
  FOREIGN KEY (fusion_group_id, tenant_id)
    REFERENCES fusion_groups (id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE review_run_agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  review_run_id uuid NOT NULL,
  agent_manifest_id uuid NOT NULL REFERENCES agent_manifests (id) ON DELETE RESTRICT,
  configuration_id uuid,
  fusion_group_id uuid,
  stage text NOT NULL CHECK (length(stage) > 0),
  status text NOT NULL
    CHECK (status IN ('pending', 'running', 'completed', 'failed', 'skipped')),
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (review_run_id, tenant_id)
    REFERENCES review_runs (id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (configuration_id, tenant_id)
    REFERENCES agent_configurations (id, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (fusion_group_id, tenant_id)
    REFERENCES fusion_groups (id, tenant_id) ON DELETE RESTRICT
);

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

CREATE TRIGGER agent_manifests_immutable_when_referenced
  BEFORE UPDATE OR DELETE ON agent_manifests
  FOR EACH ROW
  EXECUTE FUNCTION prevent_referenced_agent_manifest_mutation();

CREATE INDEX agent_configurations_tenant_repository_idx
  ON agent_configurations (tenant_id, repository_id, agent_manifest_id);
CREATE INDEX fusion_groups_tenant_run_idx
  ON fusion_groups (tenant_id, review_run_id);
CREATE INDEX fusion_group_members_group_idx
  ON fusion_group_members (fusion_group_id, position);
CREATE INDEX review_run_agents_tenant_run_idx
  ON review_run_agents (tenant_id, review_run_id, stage);
CREATE INDEX review_run_agents_tenant_configuration_idx
  ON review_run_agents (tenant_id, configuration_id);
