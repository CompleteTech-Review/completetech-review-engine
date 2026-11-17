-- Run atomically as table owner. Validation must see all tenants under FORCE RLS.
-- Locks keep services out until FORCE is restored; failure rolls everything back.
LOCK TABLE review_runs, repository_config_snapshots IN ACCESS EXCLUSIVE MODE;
ALTER TABLE review_runs NO FORCE ROW LEVEL SECURITY;
ALTER TABLE repository_config_snapshots NO FORCE ROW LEVEL SECURITY;
-- Legacy rows have no verified blob or canonical document; never fabricate them.
ALTER TABLE repository_config_snapshots
  ADD COLUMN source_blob_sha text,
  ADD COLUMN canonical_document text,
  ADD COLUMN canonical_digest text,
  ADD CONSTRAINT repository_config_verified_shape CHECK (
    (source_blob_sha IS NULL AND canonical_document IS NULL AND canonical_digest IS NULL)
    OR (source_blob_sha IS NOT NULL AND canonical_digest IS NOT NULL AND source_blob_sha ~ '^[0-9a-f]{40}$' AND canonical_document IS NOT NULL
      AND octet_length(canonical_document) <= 1048576
      AND canonical_digest ~ '^[0-9a-f]{64}$'
      AND canonical_document::jsonb = document
      AND canonical_digest = encode(sha256(convert_to(canonical_document, 'UTF8')), 'hex'))
  ),
  ADD CONSTRAINT repository_config_binding_key UNIQUE (id, repository_id, tenant_id);

ALTER TABLE review_runs ADD COLUMN repository_config_snapshot_id uuid,
  ADD CONSTRAINT review_runs_config_snapshot_fk
  FOREIGN KEY (repository_config_snapshot_id, repository_id, tenant_id)
  REFERENCES repository_config_snapshots (id, repository_id, tenant_id) ON DELETE RESTRICT;
CREATE INDEX review_runs_config_snapshot_idx ON review_runs (repository_config_snapshot_id, repository_id, tenant_id);

CREATE FUNCTION guard_verified_config_snapshot() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.canonical_document IS NOT NULL THEN
      RAISE EXCEPTION 'verified configuration provenance is retained' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.canonical_document IS NOT NULL OR NEW.canonical_document IS NOT NULL THEN
    RAISE EXCEPTION 'verified configuration provenance is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER repository_config_verified_guard BEFORE UPDATE OR DELETE ON repository_config_snapshots
  FOR EACH ROW EXECUTE FUNCTION guard_verified_config_snapshot();

CREATE FUNCTION guard_bound_config_run() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE c record; s record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.repository_config_snapshot_id IS NOT NULL THEN
      RAISE EXCEPTION 'bound review run is retained' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.repository_config_snapshot_id IS NOT NULL THEN
    IF (NEW.repository_config_snapshot_id, NEW.tenant_id, NEW.repository_id, NEW.pull_request_id,
        NEW.commit_snapshot_id, NEW.head_sha, NEW.id)
       IS DISTINCT FROM
       (OLD.repository_config_snapshot_id, OLD.tenant_id, OLD.repository_id, OLD.pull_request_id,
        OLD.commit_snapshot_id, OLD.head_sha, OLD.id) THEN
      RAISE EXCEPTION 'bound review run identity is immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.repository_config_snapshot_id IS NULL THEN RETURN NEW; END IF;
  -- FOR SHARE conflicts with updates/deletes, including non-key updates. Invoker
  -- visibility is required; absent or hidden rows fail closed. The locks last to commit.
  EXECUTE format('SELECT source_branch, source_sha, canonical_document FROM %I.repository_config_snapshots WHERE id=$1 AND repository_id=$2 AND tenant_id=$3 FOR SHARE', TG_TABLE_SCHEMA)
    INTO c USING NEW.repository_config_snapshot_id, NEW.repository_id, NEW.tenant_id;
  IF c.canonical_document IS NULL THEN
    RAISE EXCEPTION 'verified configuration unavailable' USING ERRCODE = '23514';
  END IF;
  EXECUTE format('SELECT base_sha, capture_base_ref, capture_document FROM %I.commit_snapshots WHERE id=$1 AND repository_id=$2 AND tenant_id=$3 AND pull_request_id=$4 AND head_sha=$5 FOR SHARE', TG_TABLE_SCHEMA)
    INTO s USING NEW.commit_snapshot_id, NEW.repository_id, NEW.tenant_id, NEW.pull_request_id, NEW.head_sha;
  IF s.capture_document IS NULL OR s.capture_base_ref IS NULL
    OR s.base_sha IS DISTINCT FROM c.source_sha OR s.capture_base_ref IS DISTINCT FROM c.source_branch THEN
    RAISE EXCEPTION 'verified capture base does not match configuration' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER review_runs_config_guard BEFORE INSERT OR UPDATE OR DELETE ON review_runs
  FOR EACH ROW EXECUTE FUNCTION guard_bound_config_run();

-- TRUNCATE bypasses row triggers and RLS; reject it even when only legacy rows exist.
CREATE FUNCTION reject_config_binding_truncate() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'configuration retention prohibits truncate' USING ERRCODE = '23514';
END $$;
CREATE TRIGGER repository_config_no_truncate BEFORE TRUNCATE ON repository_config_snapshots
  FOR EACH STATEMENT EXECUTE FUNCTION reject_config_binding_truncate();
CREATE TRIGGER review_runs_config_no_truncate BEFORE TRUNCATE ON review_runs
  FOR EACH STATEMENT EXECUTE FUNCTION reject_config_binding_truncate();

ALTER TABLE repository_config_snapshots FORCE ROW LEVEL SECURITY;
ALTER TABLE review_runs FORCE ROW LEVEL SECURITY;
