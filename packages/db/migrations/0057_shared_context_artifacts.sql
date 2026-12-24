-- Ciphertext only. The linked immutable lineage pins the run identity and digest.
ALTER TABLE context_snapshots ADD CONSTRAINT context_snapshots_artifact_key
  UNIQUE (id, review_run_id, head_sha, tenant_id, content_hash);
CREATE TABLE shared_context_artifacts (
  tenant_id uuid NOT NULL,
  review_run_id uuid NOT NULL,
  head_sha text NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  context_snapshot_id uuid NOT NULL,
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  byte_length integer NOT NULL CHECK (byte_length BETWEEN 1 AND 4194304),
  expires_at timestamptz NOT NULL,
  ciphertext bytea NOT NULL CHECK (octet_length(ciphertext) BETWEEN 1 AND 6291456),
  PRIMARY KEY (tenant_id, review_run_id),
  FOREIGN KEY (context_snapshot_id, review_run_id, head_sha, tenant_id, content_hash)
    REFERENCES context_snapshots(id, review_run_id, head_sha, tenant_id, content_hash) ON DELETE RESTRICT
);
ALTER TABLE shared_context_artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE shared_context_artifacts FORCE ROW LEVEL SECURITY;
CREATE POLICY ctr_tenant_access ON shared_context_artifacts AS PERMISSIVE FOR ALL TO PUBLIC USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id());
CREATE POLICY ctr_tenant_guard ON shared_context_artifacts AS RESTRICTIVE FOR ALL TO PUBLIC USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id());
CREATE TRIGGER review_lineage_immutable BEFORE UPDATE OR DELETE ON shared_context_artifacts FOR EACH ROW EXECUTE FUNCTION prevent_review_lineage_mutation();
CREATE TRIGGER review_lineage_prevent_truncate BEFORE TRUNCATE ON shared_context_artifacts FOR EACH STATEMENT EXECUTE FUNCTION prevent_review_lineage_mutation();
