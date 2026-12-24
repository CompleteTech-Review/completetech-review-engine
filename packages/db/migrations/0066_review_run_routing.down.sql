-- Run atomically as the table-owning migration login, with writers stopped.
DO $$
DECLARE owner_oid oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname=current_user);
BEGIN
  IF current_user <> session_user OR owner_oid IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class WHERE oid=pg_catalog.to_regclass(pg_catalog.format('%I.review_run_routing',current_schema()))
      AND relkind='r' AND relowner=owner_oid
  ) THEN
    RAISE EXCEPTION 'routing rollback requires the table-owning migration login' USING ERRCODE='42501';
  END IF;
END $$;
-- Lock before removing FORCE so no writer races the all-tenant retention check.
LOCK TABLE review_run_routing IN ACCESS EXCLUSIVE MODE;
ALTER TABLE review_run_routing NO FORCE ROW LEVEL SECURITY;
SET LOCAL row_security=off;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM review_run_routing) THEN
    RAISE EXCEPTION 'cannot discard retained review run routing' USING ERRCODE = '23514';
  END IF;
END $$;
ALTER TABLE review_run_routing FORCE ROW LEVEL SECURITY;
DROP TABLE review_run_routing;
DROP FUNCTION prevent_review_run_routing_mutation();
