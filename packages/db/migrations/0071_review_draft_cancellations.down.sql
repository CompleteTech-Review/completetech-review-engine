-- Run atomically as the table-owning migration login, with writers stopped.
DO $$
DECLARE owner_oid oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname=current_user);
BEGIN
  IF current_user <> session_user OR owner_oid IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class WHERE oid=pg_catalog.to_regclass(pg_catalog.format('%I.review_draft_cancellations',current_schema()))
      AND relkind='r' AND relowner=owner_oid
  ) THEN
    RAISE EXCEPTION 'draft cancellation rollback requires the table-owning migration login' USING ERRCODE='42501';
  END IF;
END $$;
-- Lock before removing FORCE so no writer races the all-tenant retention check.
LOCK TABLE review_draft_cancellations IN ACCESS EXCLUSIVE MODE;
ALTER TABLE review_draft_cancellations NO FORCE ROW LEVEL SECURITY;
SET LOCAL row_security=off;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM review_draft_cancellations) THEN
    RAISE EXCEPTION 'cannot discard retained review draft cancellations' USING ERRCODE = '23514';
  END IF;
END $$;
ALTER TABLE review_draft_cancellations FORCE ROW LEVEL SECURITY;
DROP TABLE review_draft_cancellations;
DROP FUNCTION prevent_review_draft_cancellation_mutation();
