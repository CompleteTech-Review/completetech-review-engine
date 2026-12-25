-- Execute atomically as the non-bypass migration owner. The locks precede the
-- FORCE toggle so concurrent writes cannot cross the all-tenant retention check.
DO $rollback$
BEGIN
  LOCK TABLE payment_provider_events, reconciliation_records IN ACCESS EXCLUSIVE MODE;
  ALTER TABLE payment_provider_events NO FORCE ROW LEVEL SECURITY;
  ALTER TABLE reconciliation_records NO FORCE ROW LEVEL SECURITY;
  IF EXISTS (SELECT 1 FROM payment_provider_events)
    OR EXISTS (SELECT 1 FROM reconciliation_records) THEN
    RAISE EXCEPTION 'cannot remove payment retention guards while records remain'
      USING ERRCODE = '23514';
  END IF;
  ALTER TABLE reconciliation_records FORCE ROW LEVEL SECURITY;
  ALTER TABLE payment_provider_events FORCE ROW LEVEL SECURITY;
  DROP INDEX payment_provider_events_stuck_idx;
  DROP TRIGGER reconciliation_records_no_truncate ON reconciliation_records;
  DROP TRIGGER reconciliation_records_retention ON reconciliation_records;
  DROP FUNCTION guard_reconciliation_retention();
  DROP TRIGGER payment_provider_events_no_truncate ON payment_provider_events;
  DROP TRIGGER payment_provider_events_retention ON payment_provider_events;
  DROP FUNCTION guard_payment_event_retention();
END;
$rollback$;
