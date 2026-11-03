-- 0019: persisted idempotency keys for the remaining state-changing write paths.
-- Existing rows receive a one-off legacy key from a volatile default, which is then
-- dropped. New writers may supply a key; an omitted key is derived by a BEFORE INSERT
-- trigger from the row's natural identity so a retry collides. billing_channels is the
-- exception: it requires either an explicit key or a provider external_ref, because its
-- effective_from default would make a derived key non-deterministic. The unique index is
-- full, not partial.

CREATE OR REPLACE FUNCTION assign_idempotency_key()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.idempotency_key IS NOT NULL THEN
    RETURN NEW;
  END IF;

  -- Separate statements, not one CASE expression: PL/pgSQL resolves every
  -- NEW.<column> reference in a prepared expression, including branches that
  -- belong to other tables.
  IF TG_TABLE_NAME = 'delivery_reconciliations' THEN
    NEW.idempotency_key :=
      'db:reconciliation:' || NEW.tenant_id::text || ':' || NEW.delivery_id || ':' ||
      NEW.status;
  ELSIF TG_TABLE_NAME = 'review_runs' THEN
    NEW.idempotency_key :=
      'db:review:' || NEW.tenant_id::text || ':' || NEW.pull_request_id::text || ':' ||
      NEW.commit_snapshot_id::text || ':' || NEW.head_sha;
  ELSIF TG_TABLE_NAME = 'review_run_agents' THEN
    NEW.idempotency_key :=
      'db:agent:' || NEW.tenant_id::text || ':' || NEW.review_run_id::text || ':' ||
      NEW.agent_manifest_id::text || ':' || coalesce(NEW.configuration_id::text, '') || ':' ||
      coalesce(NEW.fusion_group_id::text, '') || ':' || NEW.stage;
  ELSIF TG_TABLE_NAME = 'billing_channels' THEN
    IF NEW.external_ref IS NULL THEN
      RAISE EXCEPTION 'billing channel changes require idempotency_key or external_ref';
    END IF;
    NEW.idempotency_key :=
      'db:billing-channel:' || NEW.tenant_id::text || ':' || NEW.billing_account_id::text ||
      ':' || NEW.channel || ':' || NEW.external_ref;
  ELSIF TG_TABLE_NAME = 'subscriptions' THEN
    NEW.idempotency_key :=
      'db:subscription:' || NEW.tenant_id::text || ':' || NEW.billing_account_id::text ||
      ':' || NEW.plan_id::text || ':' ||
      (extract(epoch FROM NEW.current_period_start) * 1000000)::bigint::text;
  ELSIF TG_TABLE_NAME = 'suppressions' THEN
    NEW.idempotency_key :=
      'db:suppression:' || NEW.tenant_id::text || ':' || NEW.audit_event_id::text || ':' ||
      NEW.scope || ':' || coalesce(NEW.fingerprint, '') || ':' ||
      coalesce(NEW.rule_key, '') || ':' || coalesce(NEW.repository_id::text, '') || ':' ||
      coalesce(NEW.finding_id::text, '');
  ELSIF TG_TABLE_NAME = 'overrides' THEN
    NEW.idempotency_key :=
      'db:override:' || NEW.tenant_id::text || ':' || NEW.review_run_id::text || ':' ||
      NEW.finding_id::text || ':' || NEW.scope || ':' || coalesce(NEW.rule_key, '') || ':' ||
      coalesce(NEW.repository_id::text, '') || ':' || coalesce(NEW.policy_ref, '') || ':' ||
      coalesce(NEW.audit_event_id::text, '') || ':' || NEW.head_sha;
  END IF;
  RETURN NEW;
END;
$$;

ALTER TABLE delivery_reconciliations
  ADD COLUMN idempotency_key text NOT NULL DEFAULT ('legacy:' || gen_random_uuid()::text);
ALTER TABLE delivery_reconciliations ALTER COLUMN idempotency_key DROP DEFAULT;
ALTER TABLE delivery_reconciliations
  ADD CONSTRAINT delivery_reconciliations_idempotency_key_check
  CHECK (length(idempotency_key) > 0);
CREATE UNIQUE INDEX delivery_reconciliations_tenant_key_idx
  ON delivery_reconciliations (tenant_id, idempotency_key);
CREATE TRIGGER delivery_reconciliations_assign_key
  BEFORE INSERT ON delivery_reconciliations
  FOR EACH ROW EXECUTE FUNCTION assign_idempotency_key();

ALTER TABLE review_runs
  ADD COLUMN idempotency_key text NOT NULL DEFAULT ('legacy:' || gen_random_uuid()::text);
ALTER TABLE review_runs ALTER COLUMN idempotency_key DROP DEFAULT;
ALTER TABLE review_runs
  ADD CONSTRAINT review_runs_idempotency_key_check CHECK (length(idempotency_key) > 0);
CREATE UNIQUE INDEX review_runs_tenant_key_idx ON review_runs (tenant_id, idempotency_key);
CREATE TRIGGER review_runs_assign_key
  BEFORE INSERT ON review_runs
  FOR EACH ROW EXECUTE FUNCTION assign_idempotency_key();

ALTER TABLE review_run_agents
  ADD COLUMN idempotency_key text NOT NULL DEFAULT ('legacy:' || gen_random_uuid()::text);
ALTER TABLE review_run_agents ALTER COLUMN idempotency_key DROP DEFAULT;
ALTER TABLE review_run_agents
  ADD CONSTRAINT review_run_agents_idempotency_key_check
  CHECK (length(idempotency_key) > 0);
CREATE UNIQUE INDEX review_run_agents_tenant_key_idx
  ON review_run_agents (tenant_id, idempotency_key);
CREATE TRIGGER review_run_agents_assign_key
  BEFORE INSERT ON review_run_agents
  FOR EACH ROW EXECUTE FUNCTION assign_idempotency_key();

ALTER TABLE billing_channels
  ADD COLUMN idempotency_key text NOT NULL DEFAULT ('legacy:' || gen_random_uuid()::text);
ALTER TABLE billing_channels ALTER COLUMN idempotency_key DROP DEFAULT;
ALTER TABLE billing_channels
  ADD CONSTRAINT billing_channels_idempotency_key_check
  CHECK (length(idempotency_key) > 0);
CREATE UNIQUE INDEX billing_channels_tenant_key_idx
  ON billing_channels (tenant_id, idempotency_key);
CREATE TRIGGER billing_channels_assign_key
  BEFORE INSERT ON billing_channels
  FOR EACH ROW EXECUTE FUNCTION assign_idempotency_key();

ALTER TABLE subscriptions
  ADD COLUMN idempotency_key text NOT NULL DEFAULT ('legacy:' || gen_random_uuid()::text);
ALTER TABLE subscriptions ALTER COLUMN idempotency_key DROP DEFAULT;
ALTER TABLE subscriptions
  ADD CONSTRAINT subscriptions_idempotency_key_check CHECK (length(idempotency_key) > 0);
CREATE UNIQUE INDEX subscriptions_tenant_key_idx ON subscriptions (tenant_id, idempotency_key);
CREATE TRIGGER subscriptions_assign_key
  BEFORE INSERT ON subscriptions
  FOR EACH ROW EXECUTE FUNCTION assign_idempotency_key();

ALTER TABLE suppressions
  ADD COLUMN idempotency_key text NOT NULL DEFAULT ('legacy:' || gen_random_uuid()::text);
ALTER TABLE suppressions ALTER COLUMN idempotency_key DROP DEFAULT;
ALTER TABLE suppressions
  ADD CONSTRAINT suppressions_idempotency_key_check CHECK (length(idempotency_key) > 0);
CREATE UNIQUE INDEX suppressions_tenant_key_idx ON suppressions (tenant_id, idempotency_key);
CREATE TRIGGER suppressions_assign_key
  BEFORE INSERT ON suppressions
  FOR EACH ROW EXECUTE FUNCTION assign_idempotency_key();

ALTER TABLE overrides
  ADD COLUMN idempotency_key text NOT NULL DEFAULT ('legacy:' || gen_random_uuid()::text);
ALTER TABLE overrides ALTER COLUMN idempotency_key DROP DEFAULT;
ALTER TABLE overrides
  ADD CONSTRAINT overrides_idempotency_key_check CHECK (length(idempotency_key) > 0);
CREATE UNIQUE INDEX overrides_tenant_key_idx ON overrides (tenant_id, idempotency_key);
CREATE TRIGGER overrides_assign_key
  BEFORE INSERT ON overrides
  FOR EACH ROW EXECUTE FUNCTION assign_idempotency_key();

CREATE OR REPLACE FUNCTION prevent_idempotency_key_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key THEN
    RAISE EXCEPTION 'idempotency_key is immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER delivery_reconciliations_key_immutable
  BEFORE UPDATE ON delivery_reconciliations
  FOR EACH ROW EXECUTE FUNCTION prevent_idempotency_key_change();
CREATE TRIGGER review_runs_key_immutable
  BEFORE UPDATE ON review_runs
  FOR EACH ROW EXECUTE FUNCTION prevent_idempotency_key_change();
CREATE TRIGGER review_run_agents_key_immutable
  BEFORE UPDATE ON review_run_agents
  FOR EACH ROW EXECUTE FUNCTION prevent_idempotency_key_change();
CREATE TRIGGER billing_channels_key_immutable
  BEFORE UPDATE ON billing_channels
  FOR EACH ROW EXECUTE FUNCTION prevent_idempotency_key_change();
CREATE TRIGGER subscriptions_key_immutable
  BEFORE UPDATE ON subscriptions
  FOR EACH ROW EXECUTE FUNCTION prevent_idempotency_key_change();

CREATE OR REPLACE FUNCTION freeze_suppression()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.repository_id IS DISTINCT FROM OLD.repository_id
     OR NEW.finding_id IS DISTINCT FROM OLD.finding_id
     OR NEW.fingerprint IS DISTINCT FROM OLD.fingerprint
     OR NEW.rule_key IS DISTINCT FROM OLD.rule_key
     OR NEW.scope IS DISTINCT FROM OLD.scope
     OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.audit_event_id IS DISTINCT FROM OLD.audit_event_id
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     OR NEW.details IS DISTINCT FROM OLD.details
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'suppression % is immutable', OLD.id;
  END IF;
  IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
    RAISE EXCEPTION 'suppression % is already revoked', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
