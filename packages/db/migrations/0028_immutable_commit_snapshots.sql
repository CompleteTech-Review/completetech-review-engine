-- Verified captures retain their exact, versioned canonical acquisition document.
-- Historical rows remain explicitly unverified; no digest is invented for them.
ALTER TABLE commit_snapshots
  ADD COLUMN capture_document text,
  ADD COLUMN capture_content_hash text,
  ADD COLUMN capture_app_namespace text,
  ADD COLUMN capture_installation_id uuid,
  ADD COLUMN capture_github_app_id bigint,
  ADD COLUMN merge_base_sha text;

ALTER TABLE commit_snapshots ADD CONSTRAINT commit_snapshots_capture_shape CHECK (
  (capture_document IS NULL AND capture_content_hash IS NULL
    AND capture_app_namespace IS NULL AND capture_installation_id IS NULL
    AND capture_github_app_id IS NULL AND merge_base_sha IS NULL)
  OR
  (capture_document IS NOT NULL AND capture_content_hash IS NOT NULL
    AND capture_app_namespace IS NOT NULL AND capture_installation_id IS NOT NULL
    AND capture_github_app_id IS NOT NULL AND merge_base_sha IS NOT NULL
    AND octet_length(capture_document) <= 10485760
    AND capture_content_hash ~ '^[0-9a-f]{64}$'
    AND capture_app_namespace IN ('review', 'planner')
    AND capture_github_app_id > 0 AND merge_base_sha ~ '^[0-9a-f]{40}$'
    AND base_sha IS NOT NULL AND diff IS NOT NULL)
);
-- The runner executes this file atomically. FK validation scans both tables and
-- must see all tenants even for the non-BYPASSRLS migration/table owner. Keep
-- runtime sessions out until FORCE has been restored; rollback restores it too.
-- Policies stay enabled throughout, so non-owner services never gain a bypass.
LOCK TABLE commit_snapshots, installations IN ACCESS EXCLUSIVE MODE;
ALTER TABLE commit_snapshots NO FORCE ROW LEVEL SECURITY;
ALTER TABLE installations NO FORCE ROW LEVEL SECURITY;
ALTER TABLE commit_snapshots ADD CONSTRAINT commit_snapshots_capture_installation_fk
  FOREIGN KEY (capture_installation_id, tenant_id, capture_app_namespace, capture_github_app_id)
  REFERENCES installations (id, tenant_id, app_namespace, github_app_id)
  ON DELETE RESTRICT;
ALTER TABLE installations FORCE ROW LEVEL SECURITY;
ALTER TABLE commit_snapshots FORCE ROW LEVEL SECURITY;

CREATE FUNCTION guard_commit_snapshot_capture() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  document jsonb;
  bound boolean;
  operator_owned boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.capture_document IS NOT NULL THEN
      SELECT EXISTS (
        SELECT 1 FROM pg_catalog.pg_roles r
        JOIN pg_catalog.pg_class c ON c.oid = TG_RELID
        WHERE r.rolname = current_user AND (r.rolsuper OR r.oid = c.relowner)
      ) INTO operator_owned;
      IF NOT operator_owned THEN
        RAISE EXCEPTION 'verified snapshot deletion requires retention administration'
          USING ERRCODE = '42501';
      END IF;
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.capture_document IS NOT NULL OR NEW.capture_document IS NOT NULL THEN
      RAISE EXCEPTION 'verified snapshot provenance is immutable'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.capture_document IS NULL THEN RETURN NEW; END IF;
  IF octet_length(NEW.capture_document) > 10485760 THEN
    RAISE EXCEPTION 'invalid snapshot capture document' USING ERRCODE = '23514';
  END IF;
  BEGIN
    document := NEW.capture_document::jsonb;
  EXCEPTION WHEN data_exception THEN
    RAISE EXCEPTION 'invalid snapshot capture document' USING ERRCODE = '23514';
  END;
  IF jsonb_typeof(document) IS DISTINCT FROM 'object'
    OR jsonb_typeof(NEW.files) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'invalid snapshot capture document' USING ERRCODE = '23514';
  END IF;
  IF NOT coalesce(
    jsonb_typeof(document) = 'object'
    AND (SELECT count(*) = 12 FROM jsonb_object_keys(document))
    AND document->'schemaVersion' = '1'::jsonb
    AND document->'app' = to_jsonb(NEW.capture_app_namespace)
    AND document->'headSha' = to_jsonb(NEW.head_sha)
    AND document->'baseSha' = to_jsonb(NEW.base_sha)
    AND document->'mergeBaseSha' = to_jsonb(NEW.merge_base_sha)
    AND document->'diff' = to_jsonb(NEW.diff)
    AND document->'files' = NEW.files AND jsonb_typeof(NEW.files) = 'array'
    AND jsonb_array_length(NEW.files) <= 300
    AND jsonb_typeof(document->'owner') = 'string'
    AND jsonb_typeof(document->'repo') = 'string'
    AND jsonb_typeof(document->'installationId') = 'number'
    AND jsonb_typeof(document->'repositoryId') = 'number'
    AND jsonb_typeof(document->'pullNumber') = 'number'
    AND NEW.capture_content_hash = encode(sha256(convert_to(NEW.capture_document, 'UTF8')), 'hex'),
    false
  ) THEN
    RAISE EXCEPTION 'snapshot capture integrity mismatch' USING ERRCODE = '23514';
  END IF;

  -- Invoker rights preserve RLS. The FK authenticates installation identity;
  -- this query also binds its GitHub IDs, repository grant and actual PR number.
  EXECUTE format(
    'SELECT EXISTS (
       SELECT 1 FROM %1$I.repositories r
       JOIN %1$I.pull_requests p ON p.repository_id = r.id AND p.tenant_id = r.tenant_id
       JOIN %1$I.repository_installation_bindings b ON b.repository_id = r.id AND b.tenant_id = r.tenant_id
       JOIN %1$I.installations i ON i.id = b.installation_id AND i.tenant_id = b.tenant_id
       WHERE r.id = $1 AND r.tenant_id = $2 AND p.id = $3
         AND NOT r.archived AND i.suspended_at IS NULL
         AND b.installation_id = $4 AND b.app_namespace = $5 AND b.github_app_id = $6
         AND i.app_namespace = b.app_namespace AND i.github_app_id = b.github_app_id
         AND $7->''installationId'' = to_jsonb(i.github_installation_id)
         AND $7->''repositoryId'' = to_jsonb(r.github_repo_id)
         AND $7->''pullNumber'' = to_jsonb(p.github_pr_number)
         AND (($7->>''owner'') || ''/'' || ($7->>''repo'')) = r.full_name
     )', TG_TABLE_SCHEMA)
    INTO bound USING NEW.repository_id, NEW.tenant_id, NEW.pull_request_id,
      NEW.capture_installation_id, NEW.capture_app_namespace, NEW.capture_github_app_id, document;
  IF NOT coalesce(bound, false) THEN
    RAISE EXCEPTION 'snapshot capture binding mismatch' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER commit_snapshots_capture_guard
  BEFORE INSERT OR UPDATE OR DELETE ON commit_snapshots
  FOR EACH ROW EXECUTE FUNCTION guard_commit_snapshot_capture();
