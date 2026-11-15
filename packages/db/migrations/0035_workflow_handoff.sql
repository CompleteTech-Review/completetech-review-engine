-- Routing contains identity only. Queued refs need their own retained projection;
-- the ingress dispatch projection deliberately removes refs once SQS is confirmed.
LOCK TABLE webhook_outbox IN ACCESS EXCLUSIVE MODE;
ALTER TABLE webhook_outbox NO FORCE ROW LEVEL SECURITY;
ALTER TABLE webhook_outbox ADD CONSTRAINT webhook_outbox_consumer_identity
  UNIQUE (id, tenant_id, app_namespace);
CREATE TABLE webhook_consumer_routes (
  reference_id uuid PRIMARY KEY,
  routing_tenant uuid NOT NULL,
  app_namespace text NOT NULL CHECK (app_namespace IN ('review', 'planner')),
  FOREIGN KEY (reference_id, routing_tenant, app_namespace)
    REFERENCES webhook_outbox(id, tenant_id, app_namespace) ON DELETE RESTRICT
);
REVOKE ALL ON webhook_consumer_routes FROM PUBLIC;
INSERT INTO webhook_consumer_routes(reference_id, routing_tenant, app_namespace)
  SELECT id, tenant_id, app_namespace FROM webhook_outbox;
ALTER TABLE webhook_outbox FORCE ROW LEVEL SECURITY;

CREATE FUNCTION webhook_consumer_route_sync() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  EXECUTE pg_catalog.format(
    'INSERT INTO %I.webhook_consumer_routes(reference_id,routing_tenant,app_namespace) VALUES($1,$2,$3)',
    TG_TABLE_SCHEMA
  ) USING NEW.id, NEW.tenant_id, NEW.app_namespace;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION webhook_consumer_route_sync() FROM PUBLIC;
CREATE TRIGGER webhook_consumer_route_sync AFTER INSERT ON webhook_outbox
  FOR EACH ROW EXECUTE FUNCTION webhook_consumer_route_sync();

ALTER TABLE review_runs ADD CONSTRAINT review_runs_workflow_handoff_identity
  UNIQUE (id, commit_snapshot_id, head_sha, tenant_id);

-- One admitted run has one canonical workflow even when several webhook delivery
-- references converge on the same immutable snapshot/head.
CREATE TABLE review_workflow_handoffs (
  run_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  snapshot_id uuid NOT NULL,
  head_sha text NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  repository text NOT NULL CHECK (octet_length(repository) BETWEEN 3 AND 256),
  pull_number integer NOT NULL CHECK (pull_number > 0),
  workflow_id text NOT NULL UNIQUE CHECK (workflow_id = 'ctr-queued-review-v1-' || run_id::text),
  namespace text NOT NULL CHECK (namespace ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  orchestrator_queue text NOT NULL CHECK (orchestrator_queue ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  agent_queue text NOT NULL CHECK (agent_queue ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  input_digest text NOT NULL CHECK (input_digest ~ '^[0-9a-f]{64}$'),
  state text NOT NULL DEFAULT 'prepared' CHECK (state IN ('prepared', 'starting', 'started', 'cancelled')),
  attempted_at timestamptz,
  temporal_run_id uuid,
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (orchestrator_queue <> agent_queue),
  CHECK ((state IN ('prepared','cancelled')) = (attempted_at IS NULL)),
  CHECK ((state = 'started') = (temporal_run_id IS NOT NULL)),
  CHECK ((state = 'cancelled') = (cancelled_at IS NOT NULL)),
  UNIQUE (run_id, tenant_id),
  FOREIGN KEY (run_id, snapshot_id, head_sha, tenant_id)
    REFERENCES review_runs(id, commit_snapshot_id, head_sha, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (snapshot_id, tenant_id) REFERENCES commit_snapshots(id, tenant_id) ON DELETE RESTRICT
);

CREATE TABLE webhook_workflow_receipts (
  reference_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  app_namespace text NOT NULL DEFAULT 'review' CHECK (app_namespace = 'review'),
  run_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (reference_id, tenant_id, app_namespace)
    REFERENCES webhook_outbox(id, tenant_id, app_namespace) ON DELETE RESTRICT,
  FOREIGN KEY (run_id, tenant_id) REFERENCES review_workflow_handoffs(run_id, tenant_id) ON DELETE RESTRICT
);

ALTER TABLE review_workflow_handoffs ENABLE ROW LEVEL SECURITY;
ALTER TABLE review_workflow_handoffs FORCE ROW LEVEL SECURITY;
CREATE POLICY ctr_tenant_access ON review_workflow_handoffs AS PERMISSIVE FOR ALL TO PUBLIC
  USING (tenant_id = tenant_context_id()) WITH CHECK (tenant_id = tenant_context_id());
CREATE POLICY ctr_tenant_guard ON review_workflow_handoffs AS RESTRICTIVE FOR ALL TO PUBLIC
  USING (tenant_id = tenant_context_id()) WITH CHECK (tenant_id = tenant_context_id());
ALTER TABLE webhook_workflow_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_workflow_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY ctr_tenant_access ON webhook_workflow_receipts AS PERMISSIVE FOR ALL TO PUBLIC
  USING (tenant_id = tenant_context_id()) WITH CHECK (tenant_id = tenant_context_id());
CREATE POLICY ctr_tenant_guard ON webhook_workflow_receipts AS RESTRICTIVE FOR ALL TO PUBLIC
  USING (tenant_id = tenant_context_id()) WITH CHECK (tenant_id = tenant_context_id());

CREATE FUNCTION workflow_handoff_immutable_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'retained workflow handoffs cannot be deleted' USING ERRCODE='23514';
  END IF;
  IF ROW(NEW.run_id,NEW.tenant_id,NEW.snapshot_id,NEW.head_sha,NEW.content_hash,NEW.repository,NEW.pull_number,
    NEW.workflow_id,NEW.namespace,NEW.orchestrator_queue,NEW.agent_queue,NEW.input_digest,NEW.created_at)
    IS DISTINCT FROM ROW(OLD.run_id,OLD.tenant_id,OLD.snapshot_id,OLD.head_sha,OLD.content_hash,OLD.repository,OLD.pull_number,
    OLD.workflow_id,OLD.namespace,OLD.orchestrator_queue,OLD.agent_queue,OLD.input_digest,OLD.created_at)
  THEN RAISE EXCEPTION 'workflow handoff identity is immutable' USING ERRCODE='23514'; END IF;
  IF (OLD.state='prepared' AND NOT (NEW.state='prepared' OR
       (NEW.state='starting' AND NEW.attempted_at IS NOT NULL) OR
       (NEW.state='cancelled' AND NEW.cancelled_at IS NOT NULL)))
     OR (OLD.state='starting' AND NEW.state NOT IN ('starting','started'))
     OR (OLD.state IN ('started','cancelled') AND ROW(NEW.state,NEW.attempted_at,NEW.temporal_run_id,NEW.cancelled_at)
         IS DISTINCT FROM ROW(OLD.state,OLD.attempted_at,OLD.temporal_run_id,OLD.cancelled_at))
     OR (OLD.attempted_at IS NOT NULL AND NEW.attempted_at IS DISTINCT FROM OLD.attempted_at)
  THEN RAISE EXCEPTION 'invalid workflow handoff transition' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
-- The exact DB timestamp is assigned in this trigger, not supplied by callers.
CREATE FUNCTION workflow_handoff_attempt_clock() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.state <> 'prepared' OR NEW.attempted_at IS NOT NULL OR NEW.temporal_run_id IS NOT NULL OR NEW.cancelled_at IS NOT NULL THEN
      RAISE EXCEPTION 'new workflow handoff must be prepared' USING ERRCODE='23514';
    END IF;
  ELSIF OLD.state='prepared' AND NEW.state='starting' THEN
    NEW.attempted_at := clock_timestamp();
  ELSIF OLD.state='prepared' AND NEW.state='cancelled' THEN
    NEW.cancelled_at := clock_timestamp();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER workflow_handoff_a_attempt_clock BEFORE INSERT OR UPDATE ON review_workflow_handoffs
  FOR EACH ROW EXECUTE FUNCTION workflow_handoff_attempt_clock();
CREATE TRIGGER workflow_handoff_z_immutable BEFORE UPDATE OR DELETE ON review_workflow_handoffs
  FOR EACH ROW EXECUTE FUNCTION workflow_handoff_immutable_guard();

CREATE FUNCTION webhook_workflow_receipt_immutable_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'retained webhook workflow receipts are immutable' USING ERRCODE='23514';
END $$;
CREATE TRIGGER webhook_workflow_receipt_immutable BEFORE UPDATE OR DELETE ON webhook_workflow_receipts
  FOR EACH ROW EXECUTE FUNCTION webhook_workflow_receipt_immutable_guard();
