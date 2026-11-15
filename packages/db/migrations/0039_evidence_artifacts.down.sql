-- Disposable owner inverse only, executed in one transaction. Retained metadata
-- (pending or ready, expired or not) must never disappear during rollback.
LOCK TABLE evidence_artifacts IN ACCESS EXCLUSIVE MODE;
ALTER TABLE evidence_artifacts NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM evidence_artifacts) THEN
    RAISE EXCEPTION 'evidence rollback requires no retained artifact metadata' USING ERRCODE = '23514';
  END IF;
END $$;
ALTER TABLE evidence_artifacts FORCE ROW LEVEL SECURITY;
DROP TABLE evidence_artifacts;
DROP FUNCTION preserve_evidence_artifact();
DROP FUNCTION prevent_evidence_artifact_truncate();
