-- Refuse to silently discard retained encrypted artifacts.
LOCK TABLE shared_context_artifacts IN ACCESS EXCLUSIVE MODE;
ALTER TABLE shared_context_artifacts NO FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM shared_context_artifacts) THEN
    RAISE EXCEPTION 'shared context artifacts must be deliberately removed before rollback';
  END IF;
END $$;
DROP TABLE shared_context_artifacts;
ALTER TABLE context_snapshots DROP CONSTRAINT context_snapshots_artifact_key;
