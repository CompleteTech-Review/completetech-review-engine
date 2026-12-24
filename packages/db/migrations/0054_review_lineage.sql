-- Additive review lineage. Existing invocation and evidence rows remain valid;
-- callers opt in by writing the immutable provenance record after invocation.
CREATE TABLE context_snapshots (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  review_run_id uuid NOT NULL,
  head_sha text NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  parent_id uuid,
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, tenant_id),
  UNIQUE (id, review_run_id, head_sha, tenant_id),
  FOREIGN KEY (review_run_id, head_sha, tenant_id)
    REFERENCES review_runs(id, head_sha, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (parent_id, review_run_id, head_sha, tenant_id)
    REFERENCES context_snapshots(id, review_run_id, head_sha, tenant_id) ON DELETE RESTRICT,
  CHECK (parent_id IS NULL OR parent_id <> id)
);

-- An immediate FK alone permits cycles in a multi-row INSERT. Require the
-- parent to exist before each row; immutable parents then form an acyclic chain.
CREATE FUNCTION require_prior_context_parent() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE found_parent boolean;
BEGIN
  IF NEW.parent_id IS NOT NULL THEN
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.context_snapshots WHERE id=$1 AND review_run_id=$2 AND head_sha=$3 AND tenant_id=$4)', TG_TABLE_SCHEMA)
      INTO found_parent USING NEW.parent_id, NEW.review_run_id, NEW.head_sha, NEW.tenant_id;
    IF NOT found_parent THEN
      RAISE EXCEPTION 'context parent must already exist in the same run' USING ERRCODE = '23503';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER context_parent_must_exist BEFORE INSERT ON context_snapshots
  FOR EACH ROW EXECUTE FUNCTION require_prior_context_parent();

-- Permit the tool record to bind an artifact to the same run and head.
ALTER TABLE evidence_artifacts ADD CONSTRAINT evidence_artifacts_lineage_key
  UNIQUE (id, review_run_id, head_sha, tenant_id);
CREATE TABLE tool_executions (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  review_run_id uuid NOT NULL,
  head_sha text NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  context_snapshot_id uuid NOT NULL,
  evidence_artifact_id uuid,
  tool_name text NOT NULL CHECK (octet_length(tool_name) BETWEEN 1 AND 512 AND tool_name ~ '[^[:space:]]'),
  status text NOT NULL CHECK (status IN ('completed', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, tenant_id),
  FOREIGN KEY (context_snapshot_id, review_run_id, head_sha, tenant_id)
    REFERENCES context_snapshots(id, review_run_id, head_sha, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (evidence_artifact_id, review_run_id, head_sha, tenant_id)
    REFERENCES evidence_artifacts(id, review_run_id, head_sha, tenant_id) ON DELETE RESTRICT
);

-- The invocation already carries usage and finding_votes carries per-finding
-- votes. This one-to-one record pins its context, endpoint and template.
CREATE TABLE model_invocation_lineage (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  model_invocation_id uuid NOT NULL,
  review_run_id uuid NOT NULL,
  head_sha text NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  context_snapshot_id uuid NOT NULL,
  endpoint_fingerprint text NOT NULL CHECK (endpoint_fingerprint ~ '^[0-9a-f]{64}$'),
  template_version text NOT NULL CHECK (octet_length(template_version) BETWEEN 1 AND 512 AND template_version ~ '[^[:space:]]'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, model_invocation_id),
  FOREIGN KEY (model_invocation_id, review_run_id, tenant_id)
    REFERENCES model_invocations(id, review_run_id, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (context_snapshot_id, review_run_id, head_sha, tenant_id)
    REFERENCES context_snapshots(id, review_run_id, head_sha, tenant_id) ON DELETE RESTRICT
);

CREATE FUNCTION prevent_review_lineage_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'review lineage is immutable' USING ERRCODE = '23514';
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['context_snapshots', 'tool_executions', 'model_invocation_lineage'] LOOP
    EXECUTE format('CREATE TRIGGER review_lineage_immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION prevent_review_lineage_mutation()', t);
    EXECUTE format('CREATE TRIGGER review_lineage_prevent_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION prevent_review_lineage_mutation()', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY ctr_tenant_access ON %I AS PERMISSIVE FOR ALL TO PUBLIC USING (tenant_id = %I.tenant_context_id()) WITH CHECK (tenant_id = %I.tenant_context_id())', t, current_schema(), current_schema());
    EXECUTE format('CREATE POLICY ctr_tenant_guard ON %I AS RESTRICTIVE FOR ALL TO PUBLIC USING (tenant_id = %I.tenant_context_id()) WITH CHECK (tenant_id = %I.tenant_context_id())', t, current_schema(), current_schema());
  END LOOP;
END $$;
