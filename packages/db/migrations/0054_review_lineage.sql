-- Additive review lineage. Existing invocation and evidence rows remain valid;
-- callers opt in by writing the immutable provenance record after invocation.
-- Retained contexts freeze the complete run identity, while status and decision
-- remain mutable. The composite FK serializes identity changes with insertion.
ALTER TABLE pull_requests ADD CONSTRAINT pull_requests_lineage_identity_key
  UNIQUE (id, repository_id, tenant_id, github_pr_number);
ALTER TABLE review_runs ADD CONSTRAINT review_runs_lineage_identity_key
  UNIQUE (id, tenant_id, repository_id, pull_request_id, commit_snapshot_id, head_sha);
CREATE TABLE context_snapshots (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  review_run_id uuid NOT NULL,
  head_sha text NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  parent_id uuid,
  repository_id uuid NOT NULL,
  pull_request_id uuid NOT NULL,
  pull_request_number integer NOT NULL CHECK (pull_request_number > 0),
  commit_snapshot_id uuid NOT NULL,
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, tenant_id),
  UNIQUE (id, review_run_id, head_sha, tenant_id),
  FOREIGN KEY (review_run_id, tenant_id, repository_id, pull_request_id, commit_snapshot_id, head_sha)
    REFERENCES review_runs(id, tenant_id, repository_id, pull_request_id, commit_snapshot_id, head_sha) ON DELETE RESTRICT,
  FOREIGN KEY (pull_request_id, repository_id, tenant_id, pull_request_number)
    REFERENCES pull_requests(id, repository_id, tenant_id, github_pr_number) ON DELETE RESTRICT,
  FOREIGN KEY (parent_id, review_run_id, head_sha, tenant_id)
    REFERENCES context_snapshots(id, review_run_id, head_sha, tenant_id) ON DELETE RESTRICT,
  CHECK (parent_id IS NULL OR parent_id <> id)
);

-- Fill omitted identity from the visible run; supplied values are assertions.
CREATE FUNCTION capture_context_run_identity() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE r record;
BEGIN
  EXECUTE format('SELECT r.repository_id, r.pull_request_id, r.commit_snapshot_id, p.github_pr_number, s.capture_document
    FROM %1$I.review_runs r
    JOIN %1$I.pull_requests p ON (p.id,p.repository_id,p.tenant_id)=(r.pull_request_id,r.repository_id,r.tenant_id)
    JOIN %1$I.commit_snapshots s ON (s.id,s.head_sha,s.pull_request_id,s.repository_id,s.tenant_id)=(r.commit_snapshot_id,r.head_sha,r.pull_request_id,r.repository_id,r.tenant_id)
    WHERE r.id=$1 AND r.tenant_id=$2 AND r.head_sha=$3', TG_TABLE_SCHEMA)
    INTO r USING NEW.review_run_id, NEW.tenant_id, NEW.head_sha;
  IF r.repository_id IS NULL OR (NEW.repository_id IS NOT NULL AND NEW.repository_id <> r.repository_id)
    OR (NEW.pull_request_id IS NOT NULL AND NEW.pull_request_id <> r.pull_request_id)
    OR (NEW.commit_snapshot_id IS NOT NULL AND NEW.commit_snapshot_id <> r.commit_snapshot_id)
    OR (NEW.pull_request_number IS NOT NULL AND NEW.pull_request_number <> r.github_pr_number)
    OR (r.capture_document IS NOT NULL AND (r.capture_document::jsonb)->'pullNumber' IS DISTINCT FROM to_jsonb(r.github_pr_number)) THEN
    RAISE EXCEPTION 'context run identity unavailable or changed' USING ERRCODE = '23514';
  END IF;
  NEW.repository_id := r.repository_id;
  NEW.pull_request_id := r.pull_request_id;
  NEW.pull_request_number := r.github_pr_number;
  NEW.commit_snapshot_id := r.commit_snapshot_id;
  RETURN NEW;
END $$;
CREATE TRIGGER context_capture_run BEFORE INSERT ON context_snapshots
  FOR EACH ROW EXECUTE FUNCTION capture_context_run_identity();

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

-- Model invocations are inserted in a terminal state and immediately emit an
-- immutable usage event. Preserve its source fields, as well as provenance the
-- event does not contain. Legacy review_run_id changes remain subject to the
-- existing FKs; lineage attachment additionally pins that run with its FK.
CREATE FUNCTION guard_invocation_accounting() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF (NEW.id, NEW.tenant_id, NEW.reservation_id, NEW.agent_manifest_id,
      NEW.provider, NEW.model, NEW.request_id, NEW.input_tokens, NEW.output_tokens,
      NEW.cache_read_tokens, NEW.cache_write_tokens, NEW.cost_micros, NEW.currency,
      NEW.billable_units, NEW.status, NEW.idempotency_key, NEW.details, NEW.occurred_at)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.reservation_id, OLD.agent_manifest_id,
      OLD.provider, OLD.model, OLD.request_id, OLD.input_tokens, OLD.output_tokens,
      OLD.cache_read_tokens, OLD.cache_write_tokens, OLD.cost_micros, OLD.currency,
      OLD.billable_units, OLD.status, OLD.idempotency_key, OLD.details, OLD.occurred_at) THEN
    RAISE EXCEPTION 'invocation accounting and provenance are immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER model_invocations_accounting_guard BEFORE UPDATE ON model_invocations
  FOR EACH ROW EXECUTE FUNCTION guard_invocation_accounting();

ALTER TABLE usage_reservations ADD CONSTRAINT usage_reservations_lineage_key
  UNIQUE (id, tenant_id, review_run_id);

-- The invocation already carries usage and finding_votes carries per-finding
-- votes. This one-to-one record pins its context, endpoint and template.
CREATE TABLE model_invocation_lineage (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  model_invocation_id uuid NOT NULL,
  review_run_id uuid NOT NULL,
  head_sha text NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  context_snapshot_id uuid NOT NULL,
  reservation_id uuid NOT NULL,
  endpoint_fingerprint text NOT NULL CHECK (endpoint_fingerprint ~ '^[0-9a-f]{64}$'),
  template_version text NOT NULL CHECK (octet_length(template_version) BETWEEN 1 AND 512 AND template_version ~ '[^[:space:]]'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, model_invocation_id),
  FOREIGN KEY (model_invocation_id, review_run_id, tenant_id)
    REFERENCES model_invocations(id, review_run_id, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (context_snapshot_id, review_run_id, head_sha, tenant_id)
    REFERENCES context_snapshots(id, review_run_id, head_sha, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (reservation_id, tenant_id, review_run_id)
    REFERENCES usage_reservations(id, tenant_id, review_run_id) ON DELETE RESTRICT
);

-- Validate the existing immutable event; no historical fields are invented.
-- The reservation FK below binds even later changes to the same run.
CREATE FUNCTION validate_lineage_invocation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE i record; valid boolean;
BEGIN
  EXECUTE format('SELECT * FROM %I.model_invocations WHERE id=$1 AND tenant_id=$2 AND review_run_id=$3', TG_TABLE_SCHEMA)
    INTO i USING NEW.model_invocation_id, NEW.tenant_id, NEW.review_run_id;
  IF i.id IS NULL OR (NEW.reservation_id IS NOT NULL AND NEW.reservation_id <> i.reservation_id) THEN
    RAISE EXCEPTION 'lineage invocation unavailable or changed' USING ERRCODE = '23514';
  END IF;
  NEW.reservation_id := i.reservation_id;
  EXECUTE format('SELECT EXISTS (SELECT 1 FROM %1$I.usage_events e JOIN %1$I.usage_reservations r ON r.id=e.reservation_id AND r.tenant_id=e.tenant_id WHERE e.tenant_id=$1 AND e.idempotency_key=$2 AND e.reservation_id=$3 AND e.review_run_id=$4 AND r.review_run_id=$4 AND e.kind=''model'' AND e.units=$5 AND e.cost_micros=$6 AND e.details=$7)', TG_TABLE_SCHEMA)
    INTO valid USING i.tenant_id, 'model-invocation:' || i.id, i.reservation_id, i.review_run_id,
      i.billable_units, i.cost_micros, jsonb_build_object('invocation_id',i.id,'provider',i.provider,'model',i.model,
        'input_tokens',i.input_tokens,'output_tokens',i.output_tokens,'cache_read_tokens',i.cache_read_tokens,'cache_write_tokens',i.cache_write_tokens);
  IF NOT valid THEN
    RAISE EXCEPTION 'lineage invocation accounting mismatch' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER model_invocation_lineage_validate BEFORE INSERT ON model_invocation_lineage
  FOR EACH ROW EXECUTE FUNCTION validate_lineage_invocation();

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
