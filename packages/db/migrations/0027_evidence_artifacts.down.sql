-- Test-only rollback. Object bytes are managed by the separate storage lifecycle;
-- reversing metadata must never be presented as deleting retained evidence bytes.
DROP TABLE evidence_artifacts;
DROP FUNCTION preserve_evidence_artifact();
