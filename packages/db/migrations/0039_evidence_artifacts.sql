-- An upload is reserved before object storage is contacted. Pending rows preserve
-- the identity of an interrupted/uncertain write; only ready rows are downloadable.
CREATE TABLE evidence_artifacts (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  review_run_id uuid NOT NULL,
  head_sha text NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  plaintext_digest text NOT NULL CHECK (plaintext_digest ~ '^[0-9a-f]{64}$'),
  plaintext_bytes integer NOT NULL CHECK (plaintext_bytes BETWEEN 1 AND 4194304),
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at)),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready')),
  cipher_digest text CHECK (cipher_digest ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, tenant_id),
  FOREIGN KEY (review_run_id, head_sha, tenant_id)
    REFERENCES review_runs (id, head_sha, tenant_id) ON DELETE RESTRICT,
  CHECK ((status = 'pending' AND cipher_digest IS NULL)
    OR (status = 'ready' AND cipher_digest IS NOT NULL))
);

CREATE INDEX evidence_artifacts_run_idx ON evidence_artifacts (tenant_id, review_run_id);
CREATE INDEX evidence_artifacts_expiry_idx ON evidence_artifacts (expires_at);

CREATE FUNCTION preserve_evidence_artifact() RETURNS trigger
LANGUAGE plpgsql SET search_path TO pg_catalog AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending' OR NEW.cipher_digest IS NOT NULL THEN
      RAISE EXCEPTION 'evidence artifact must begin pending' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'evidence artifact metadata is retained' USING ERRCODE = '23514';
  END IF;
  IF ROW(NEW.id, NEW.tenant_id, NEW.review_run_id, NEW.head_sha,
      NEW.plaintext_digest, NEW.plaintext_bytes, NEW.expires_at, NEW.created_at)
    IS DISTINCT FROM ROW(OLD.id, OLD.tenant_id, OLD.review_run_id, OLD.head_sha,
      OLD.plaintext_digest, OLD.plaintext_bytes, OLD.expires_at, OLD.created_at)
    OR OLD.status <> 'pending' OR NEW.status <> 'ready'
    OR OLD.cipher_digest IS NOT NULL OR NEW.cipher_digest IS NULL THEN
    RAISE EXCEPTION 'evidence artifact identity is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER evidence_artifacts_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON evidence_artifacts
  FOR EACH ROW EXECUTE FUNCTION preserve_evidence_artifact();

-- TRUNCATE does not fire row-level DELETE triggers.
CREATE FUNCTION prevent_evidence_artifact_truncate() RETURNS trigger
LANGUAGE plpgsql SET search_path TO pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'evidence artifact metadata is retained' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER evidence_artifacts_prevent_truncate
  BEFORE TRUNCATE ON evidence_artifacts
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_evidence_artifact_truncate();

ALTER TABLE evidence_artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence_artifacts FORCE ROW LEVEL SECURITY;
DO $$
DECLARE target_schema text := current_schema();
DECLARE predicate text;
BEGIN
  predicate := format('tenant_id = %I.tenant_context_id()', target_schema);
  EXECUTE format('CREATE POLICY ctr_tenant_access ON %I.evidence_artifacts AS PERMISSIVE FOR ALL TO PUBLIC USING (%s) WITH CHECK (%s)',
    target_schema, predicate, predicate);
  EXECUTE format('CREATE POLICY ctr_tenant_guard ON %I.evidence_artifacts AS RESTRICTIVE FOR ALL TO PUBLIC USING (%s) WITH CHECK (%s)',
    target_schema, predicate, predicate);
END;
$$;
