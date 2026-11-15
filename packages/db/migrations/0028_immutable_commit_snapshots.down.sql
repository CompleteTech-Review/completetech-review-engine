-- A down migration must not silently erase verified provenance. Administrators
-- must first apply the documented retention procedure, respecting dependent runs
-- and receipts; the normal application role cannot delete verified captures.
LOCK TABLE commit_snapshots IN ACCESS EXCLUSIVE MODE;
ALTER TABLE commit_snapshots NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM commit_snapshots WHERE capture_document IS NOT NULL) THEN
    RAISE EXCEPTION 'retained verified snapshots prevent provenance downgrade'
      USING ERRCODE = '23514';
  END IF;
END;
$$;
ALTER TABLE commit_snapshots FORCE ROW LEVEL SECURITY;
DROP TRIGGER commit_snapshots_capture_guard ON commit_snapshots;
DROP FUNCTION guard_commit_snapshot_capture();
ALTER TABLE commit_snapshots DROP CONSTRAINT commit_snapshots_capture_installation_fk;
ALTER TABLE commit_snapshots DROP CONSTRAINT commit_snapshots_capture_shape;
ALTER TABLE commit_snapshots
  DROP COLUMN capture_document,
  DROP COLUMN capture_content_hash,
  DROP COLUMN capture_app_namespace,
  DROP COLUMN capture_installation_id,
  DROP COLUMN capture_github_app_id,
  DROP COLUMN merge_base_sha;
