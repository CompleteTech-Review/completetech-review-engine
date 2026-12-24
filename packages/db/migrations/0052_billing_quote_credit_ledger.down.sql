-- The migration runner executes this as the table owner in one transaction.
-- The locks precede the all-tenant retention check, so no writer can race it.
LOCK TABLE review_unit_quotes, credit_ledger_entries IN ACCESS EXCLUSIVE MODE;
ALTER TABLE review_unit_quotes NO FORCE ROW LEVEL SECURITY;
ALTER TABLE credit_ledger_entries NO FORCE ROW LEVEL SECURITY;
SET LOCAL row_security = off;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM review_unit_quotes) OR EXISTS (SELECT 1 FROM credit_ledger_entries) THEN
    RAISE EXCEPTION 'cannot discard retained billing quotes or credit entries' USING ERRCODE = '23514';
  END IF;
END $$;
ALTER TABLE review_unit_quotes FORCE ROW LEVEL SECURITY;
ALTER TABLE credit_ledger_entries FORCE ROW LEVEL SECURITY;
DROP TABLE credit_ledger_entries;
DROP INDEX usage_reservations_id_tenant_account_key;
DROP TABLE review_unit_quotes;
DROP FUNCTION prevent_billing_history_mutation();
