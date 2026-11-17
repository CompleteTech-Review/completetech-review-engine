-- The migration runner executes this file in one transaction as table owner.
-- Lock before disabling FORCE: no concurrent writer can cross the retention check.
LOCK TABLE review_runs, repository_config_snapshots IN ACCESS EXCLUSIVE MODE;
ALTER TABLE review_runs NO FORCE ROW LEVEL SECURITY;
ALTER TABLE repository_config_snapshots NO FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM repository_config_snapshots WHERE canonical_document IS NOT NULL)
    OR EXISTS (SELECT 1 FROM review_runs WHERE repository_config_snapshot_id IS NOT NULL) THEN
    RAISE EXCEPTION 'cannot discard retained configuration provenance or binding' USING ERRCODE = '23514';
  END IF;
END $$;
ALTER TABLE repository_config_snapshots FORCE ROW LEVEL SECURITY;
ALTER TABLE review_runs FORCE ROW LEVEL SECURITY;
DROP TRIGGER review_runs_config_no_truncate ON review_runs;
DROP TRIGGER repository_config_no_truncate ON repository_config_snapshots;
DROP FUNCTION reject_config_binding_truncate();
DROP TRIGGER review_runs_config_guard ON review_runs;
DROP FUNCTION guard_bound_config_run();
DROP TRIGGER repository_config_verified_guard ON repository_config_snapshots;
DROP FUNCTION guard_verified_config_snapshot();
DROP INDEX review_runs_config_snapshot_idx;
ALTER TABLE review_runs DROP CONSTRAINT review_runs_config_snapshot_fk, DROP COLUMN repository_config_snapshot_id;
ALTER TABLE repository_config_snapshots DROP CONSTRAINT repository_config_binding_key,
  DROP CONSTRAINT repository_config_verified_shape, DROP COLUMN source_blob_sha,
  DROP COLUMN canonical_document, DROP COLUMN canonical_digest;
