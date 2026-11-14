-- Disable the caller/revoke control grants first. Never discard lifecycle replay evidence.
ALTER TABLE installation_lifecycle_receipts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE installation_lifecycle_state NO FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM installation_lifecycle_receipts) OR EXISTS(SELECT 1 FROM installation_lifecycle_state) OR EXISTS(SELECT 1 FROM installation_control_grants)
  THEN RAISE EXCEPTION 'installation lifecycle data must be retained; disable the caller instead of downgrading'; END IF;
END $$;
DROP FUNCTION installation_lifecycle_apply(text,uuid,bigint,jsonb,jsonb);
DROP FUNCTION installation_lifecycle_read(text);
DROP TABLE installation_lifecycle_receipts,installation_lifecycle_state,installation_control_grants;
DROP FUNCTION installation_lifecycle_owner_guard();
DROP FUNCTION installation_receipt_truncate_guard();
