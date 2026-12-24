-- Run transactionally as the table-owning migration login, with writers stopped.
DO $$
DECLARE owner_oid oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname=current_user);
BEGIN
  IF current_user <> session_user OR owner_oid IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class WHERE oid=pg_catalog.to_regclass(pg_catalog.format('%I.model_probe_receipts',current_schema()))
      AND relkind='r' AND relowner=owner_oid
  ) THEN
    RAISE EXCEPTION 'probe receipt rollback requires the table-owning migration login' USING ERRCODE='42501';
  END IF;
END $$;
LOCK TABLE model_probe_receipts IN ACCESS EXCLUSIVE MODE;
ALTER TABLE model_probe_receipts NO FORCE ROW LEVEL SECURITY;
SET LOCAL row_security=off;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM model_probe_receipts) THEN
    RAISE EXCEPTION 'retained probe evidence prevents downgrade' USING ERRCODE='23514';
  END IF;
END $$;
DROP TABLE model_probe_receipts;
DROP FUNCTION guard_model_probe_receipts();
