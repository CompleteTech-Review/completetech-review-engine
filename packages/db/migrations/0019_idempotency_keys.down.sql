DROP TRIGGER delivery_reconciliations_assign_key ON delivery_reconciliations;
DROP TRIGGER delivery_reconciliations_key_immutable ON delivery_reconciliations;
ALTER TABLE delivery_reconciliations DROP COLUMN idempotency_key;
DROP TRIGGER review_runs_assign_key ON review_runs;
DROP TRIGGER review_runs_key_immutable ON review_runs;
ALTER TABLE review_runs DROP COLUMN idempotency_key;
DROP TRIGGER review_run_agents_assign_key ON review_run_agents;
DROP TRIGGER review_run_agents_key_immutable ON review_run_agents;
ALTER TABLE review_run_agents DROP COLUMN idempotency_key;
DROP TRIGGER billing_channels_assign_key ON billing_channels;
DROP TRIGGER billing_channels_key_immutable ON billing_channels;
ALTER TABLE billing_channels DROP COLUMN idempotency_key;
DROP TRIGGER subscriptions_assign_key ON subscriptions;
DROP TRIGGER subscriptions_key_immutable ON subscriptions;
ALTER TABLE subscriptions DROP COLUMN idempotency_key;
DROP TRIGGER suppressions_assign_key ON suppressions;
ALTER TABLE suppressions DROP COLUMN idempotency_key;
DROP TRIGGER overrides_assign_key ON overrides;
ALTER TABLE overrides DROP COLUMN idempotency_key;
DROP FUNCTION assign_idempotency_key();
DROP FUNCTION prevent_idempotency_key_change();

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
