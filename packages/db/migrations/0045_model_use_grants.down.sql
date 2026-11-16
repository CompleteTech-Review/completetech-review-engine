-- The migration owner must run this entire file in one transaction. Lock both
-- tables before disabling FORCE so no new retained grant can race the check.
LOCK TABLE model_use_grant_locks, model_use_grants IN ACCESS EXCLUSIVE MODE;
ALTER TABLE model_use_grant_locks NO FORCE ROW LEVEL SECURITY;
ALTER TABLE model_use_grants NO FORCE ROW LEVEL SECURITY;
SET LOCAL row_security = off;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM model_use_grants)
     OR EXISTS (SELECT 1 FROM model_use_grant_locks) THEN
    RAISE EXCEPTION 'cannot discard retained model use grant identities' USING ERRCODE = '23514';
  END IF;
END $$;
ALTER TABLE model_use_grants FORCE ROW LEVEL SECURITY;
ALTER TABLE model_use_grant_locks FORCE ROW LEVEL SECURITY;
DROP TABLE model_use_grants;
DROP TABLE model_use_grant_locks;
DROP FUNCTION guard_model_use_grant_identity();
DROP FUNCTION guard_model_use_grant_truncate();
