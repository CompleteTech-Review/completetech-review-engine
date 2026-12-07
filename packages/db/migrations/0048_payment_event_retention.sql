-- 0048: retain payment deduplication keys and immutable reconciliation claims.
-- Existing 0006 history and accepted tenant RLS policies remain unchanged.
-- Failed is terminal: retry observations/repairs require a separately recorded
-- operation, not erasure or reopening of the retained provider event.
CREATE FUNCTION guard_payment_event_retention()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'payment events are retained' USING ERRCODE = '23514';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.billing_account_id IS DISTINCT FROM OLD.billing_account_id
    OR NEW.provider IS DISTINCT FROM OLD.provider
    OR NEW.provider_event_id IS DISTINCT FROM OLD.provider_event_id
    OR NEW.event_type IS DISTINCT FROM OLD.event_type
    OR NEW.payload IS DISTINCT FROM OLD.payload
    OR NEW.received_at IS DISTINCT FROM OLD.received_at THEN
    RAISE EXCEPTION 'payment event identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW.attempts < OLD.attempts THEN
    RAISE EXCEPTION 'payment event attempts cannot decrease' USING ERRCODE = '23514';
  END IF;
  IF OLD.status IN ('processed', 'ignored', 'failed') AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'terminal payment events are immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
    (OLD.status = 'received' AND NEW.status IN ('processing', 'ignored', 'failed'))
    OR (OLD.status = 'processing' AND NEW.status IN ('processed', 'ignored', 'failed'))
  ) THEN
    RAISE EXCEPTION 'invalid payment event transition' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payment_provider_events_retention
  BEFORE UPDATE OR DELETE ON payment_provider_events
  FOR EACH ROW EXECUTE FUNCTION guard_payment_event_retention();
CREATE TRIGGER payment_provider_events_no_truncate
  BEFORE TRUNCATE ON payment_provider_events
  FOR EACH STATEMENT EXECUTE FUNCTION guard_payment_event_retention();

CREATE FUNCTION guard_reconciliation_retention()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'reconciliation records are immutable' USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER reconciliation_records_retention
  BEFORE UPDATE OR DELETE ON reconciliation_records
  FOR EACH ROW EXECUTE FUNCTION guard_reconciliation_retention();
CREATE TRIGGER reconciliation_records_no_truncate
  BEFORE TRUNCATE ON reconciliation_records
  FOR EACH STATEMENT EXECUTE FUNCTION guard_reconciliation_retention();

CREATE INDEX payment_provider_events_stuck_idx
  ON payment_provider_events (status, received_at, id)
  WHERE status IN ('received', 'processing');
