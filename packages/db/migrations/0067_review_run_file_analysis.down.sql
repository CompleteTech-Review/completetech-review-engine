-- Run atomically as the table-owning migration login, with writers stopped.
DO $$
DECLARE owner_oid oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname=current_user);
BEGIN
  IF current_user <> session_user OR owner_oid IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class WHERE oid=pg_catalog.to_regclass(pg_catalog.format('%I.review_run_file_analysis',current_schema()))
      AND relkind='r' AND relowner=owner_oid
  ) THEN
    RAISE EXCEPTION 'file analysis rollback requires the table-owning migration login' USING ERRCODE='42501';
  END IF;
END $$;
LOCK TABLE review_run_file_analysis IN ACCESS EXCLUSIVE MODE;
ALTER TABLE review_run_file_analysis NO FORCE ROW LEVEL SECURITY;
SET LOCAL row_security=off;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM review_run_file_analysis) THEN
    RAISE EXCEPTION 'cannot discard retained review run file analysis' USING ERRCODE = '23514';
  END IF;
END $$;
ALTER TABLE review_run_file_analysis FORCE ROW LEVEL SECURITY;
DROP TABLE review_run_file_analysis;
DROP FUNCTION prevent_review_run_file_analysis_mutation();
