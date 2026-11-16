-- The migration runner must execute this file in one transaction. The exclusive
-- lock prevents a concurrent capture between the retention check and DROP.
-- Owner bypass is needed to inspect all tenants under forced RLS; policies stay
-- enabled and rollback restores FORCE automatically on failure.
LOCK TABLE commit_snapshots IN ACCESS EXCLUSIVE MODE;
ALTER TABLE commit_snapshots NO FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM commit_snapshots WHERE capture_base_ref IS NOT NULL) THEN
    RAISE EXCEPTION 'cannot discard retained snapshot base branch provenance' USING ERRCODE = '23514';
  END IF;
END $$;
ALTER TABLE commit_snapshots FORCE ROW LEVEL SECURITY;
ALTER TABLE commit_snapshots DROP CONSTRAINT commit_snapshots_capture_base_ref_size;
ALTER TABLE commit_snapshots DROP COLUMN capture_base_ref;
