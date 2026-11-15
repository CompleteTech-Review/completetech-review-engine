-- 0037: unverified manual previews and DRY-RUN comment authorization only.
-- None of these states authorizes issue, label, milestone or Project creation.
CREATE TABLE planner_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  repository_id uuid NOT NULL,
  installation_id uuid NOT NULL,
  app_namespace text NOT NULL DEFAULT 'planner' CHECK (app_namespace='planner'),
  github_app_id bigint NOT NULL CHECK (github_app_id > 0),
  github_installation_id bigint NOT NULL CHECK (github_installation_id > 0),
  github_repository_id bigint NOT NULL CHECK (github_repository_id > 0),
  repository_full_name text NOT NULL CHECK (repository_full_name ~ '^[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}$'),
  issue_number integer NOT NULL CHECK (issue_number > 0),
  current_version integer CHECK (current_version > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id, tenant_id),
  UNIQUE (tenant_id, repository_id, issue_number),
  FOREIGN KEY (repository_id, tenant_id) REFERENCES repositories(id, tenant_id),
  FOREIGN KEY (installation_id, tenant_id, app_namespace, github_app_id)
    REFERENCES installations(id, tenant_id, app_namespace, github_app_id)
);

CREATE TABLE planner_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  session_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  verification_state text NOT NULL DEFAULT 'unverified_manual_preview'
    CHECK (verification_state = 'unverified_manual_preview'),
  document_json text NOT NULL CHECK (octet_length(document_json) BETWEEN 2 AND 65536 AND jsonb_typeof(document_json::jsonb) = 'object'),
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'
    AND content_hash = encode(sha256(convert_to(document_json, 'UTF8')), 'hex')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id, tenant_id),
  UNIQUE (id, session_id, tenant_id),
  UNIQUE (tenant_id, session_id, version),
  FOREIGN KEY (session_id, tenant_id) REFERENCES planner_sessions(id, tenant_id)
);
ALTER TABLE planner_sessions ADD CONSTRAINT planner_current_draft_fk
  FOREIGN KEY (tenant_id, id, current_version)
  REFERENCES planner_drafts(tenant_id, session_id, version)
  DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE planner_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  session_id uuid NOT NULL,
  reference_id uuid NOT NULL,
  app_namespace text NOT NULL DEFAULT 'planner' CHECK (app_namespace='planner'),
  comment_id bigint NOT NULL CHECK (comment_id > 0),
  actor_id bigint NOT NULL CHECK (actor_id > 0),
  actor_login text NOT NULL CHECK (actor_login ~ '^[A-Za-z0-9][A-Za-z0-9-]{0,38}$'),
  command text NOT NULL CHECK (command IN ('approve_dry_run','write_dry_run','help','unsupported')),
  command_hash text NOT NULL CHECK (command_hash ~ '^[0-9a-f]{64}$'),
  requested_version integer CHECK (requested_version > 0),
  requested_hash text CHECK (requested_hash ~ '^[0-9a-f]{64}$'),
  permission text NOT NULL CHECK (permission IN ('admin','maintain','write','triage','read','none')),
  permission_source text NOT NULL CHECK (permission_source IN ('github_live','unresolved')),
  permission_checked_at timestamptz NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('dry_run_authorized','dry_run_ready','denied','stale','help','unsupported','permission_unavailable')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id, tenant_id),
  UNIQUE (id, session_id, tenant_id),
  UNIQUE (tenant_id, session_id, comment_id, command_hash),
  FOREIGN KEY (session_id, tenant_id) REFERENCES planner_sessions(id, tenant_id),
  FOREIGN KEY (reference_id,tenant_id,app_namespace) REFERENCES webhook_outbox(id,tenant_id,app_namespace)
);

-- Issued before remote reads, under the issue-session lock. An uncompleted
-- newest fence invalidates older observations until a fresh acquisition completes.
CREATE TABLE planner_comment_fences (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  session_id uuid NOT NULL,
  comment_id bigint NOT NULL CHECK (comment_id > 0),
  reference_id uuid NOT NULL,
  app_namespace text NOT NULL DEFAULT 'planner' CHECK (app_namespace='planner'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id, tenant_id),
  UNIQUE (id, tenant_id, reference_id),
  FOREIGN KEY (session_id, tenant_id) REFERENCES planner_sessions(id, tenant_id),
  FOREIGN KEY (reference_id,tenant_id,app_namespace) REFERENCES webhook_outbox(id,tenant_id,app_namespace)
);

CREATE TABLE planner_delivery_observations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  reference_id uuid NOT NULL,
  app_namespace text NOT NULL DEFAULT 'planner' CHECK (app_namespace='planner'),
  attempt_id uuid NOT NULL,
  fence_id bigint NOT NULL,
  permission text NOT NULL CHECK (permission IN ('admin','maintain','write','triage','read','none')),
  permission_source text NOT NULL CHECK (permission_source IN ('github_live','unresolved')),
  permission_checked_at timestamptz NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decision_outcome text NOT NULL CHECK (decision_outcome IN ('dry_run_authorized','dry_run_ready','denied','stale','help','unsupported','permission_unavailable')),
  UNIQUE (id, tenant_id),
  UNIQUE (fence_id, tenant_id),
  FOREIGN KEY (reference_id,tenant_id,app_namespace) REFERENCES webhook_outbox(id,tenant_id,app_namespace),
  FOREIGN KEY (fence_id,tenant_id,reference_id) REFERENCES planner_comment_fences(id,tenant_id,reference_id),
  FOREIGN KEY (attempt_id, tenant_id) REFERENCES planner_attempts(id, tenant_id)
);

CREATE TABLE planner_dry_run_authorizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  session_id uuid NOT NULL,
  draft_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'dry_run_authorized' CHECK (state = 'dry_run_authorized'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id, tenant_id),
  UNIQUE (tenant_id, attempt_id),
  FOREIGN KEY (session_id, tenant_id) REFERENCES planner_sessions(id, tenant_id),
  FOREIGN KEY (draft_id, session_id, tenant_id) REFERENCES planner_drafts(id, session_id, tenant_id),
  FOREIGN KEY (attempt_id, session_id, tenant_id) REFERENCES planner_attempts(id, session_id, tenant_id)
);

CREATE TABLE planner_ignored_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  reference_id uuid NOT NULL,
  app_namespace text NOT NULL DEFAULT 'planner' CHECK (app_namespace='planner'),
  reason text NOT NULL CHECK (reason IN ('bot','non_command')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id, tenant_id),
  UNIQUE (tenant_id, reference_id),
  FOREIGN KEY (reference_id,tenant_id,app_namespace) REFERENCES webhook_outbox(id,tenant_id,app_namespace)
);

CREATE TABLE planner_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  session_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  body text NOT NULL CHECK (octet_length(body) BETWEEN 1 AND 8192),
  body_hash text NOT NULL CHECK (body_hash ~ '^[0-9a-f]{64}$'
    AND body_hash = encode(sha256(convert_to(body, 'UTF8')), 'hex')),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','prepared','sending','uncertain','verified')),
  lease_owner uuid,
  lease_epoch bigint NOT NULL DEFAULT 0 CHECK (lease_epoch >= 0),
  lease_until timestamptz,
  retry_not_before timestamptz,
  remote_comment_id bigint CHECK (remote_comment_id > 0),
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id, tenant_id),
  UNIQUE (tenant_id, attempt_id),
  FOREIGN KEY (session_id, tenant_id) REFERENCES planner_sessions(id, tenant_id),
  FOREIGN KEY (attempt_id, session_id, tenant_id) REFERENCES planner_attempts(id, session_id, tenant_id),
  CHECK ((lease_owner IS NULL) = (lease_until IS NULL)),
  CHECK (state <> 'pending' OR lease_owner IS NULL),
  CHECK (state NOT IN ('prepared','sending') OR lease_owner IS NOT NULL),
  CHECK ((state = 'verified') = (remote_comment_id IS NOT NULL AND verified_at IS NOT NULL)),
  CHECK (state <> 'verified' OR lease_owner IS NULL)
);

-- A trusted processor attests that its fenced send was not dispatched or was
-- explicitly rate-limited. PostgreSQL cannot independently observe remote effects.
CREATE TABLE planner_send_resolutions (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  receipt_id uuid NOT NULL,
  lease_epoch bigint NOT NULL CHECK (lease_epoch > 0),
  lease_owner uuid NOT NULL,
  reason text NOT NULL CHECK (reason IN ('not_dispatched','rate_limited')),
  retry_not_before timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, receipt_id, lease_epoch),
  FOREIGN KEY (receipt_id, tenant_id) REFERENCES planner_receipts(id, tenant_id)
);

CREATE FUNCTION preserve_planner_record() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'planner records cannot be deleted'; END IF;
  RAISE EXCEPTION 'planner records are immutable';
END $$;

CREATE FUNCTION preserve_planner_session() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'planner sessions cannot be deleted'; END IF;
  IF ROW(NEW.id,NEW.tenant_id,NEW.repository_id,NEW.installation_id,NEW.app_namespace,NEW.github_app_id,NEW.github_installation_id,NEW.github_repository_id,NEW.repository_full_name,NEW.issue_number,NEW.created_at)
    IS DISTINCT FROM ROW(OLD.id,OLD.tenant_id,OLD.repository_id,OLD.installation_id,OLD.app_namespace,OLD.github_app_id,OLD.github_installation_id,OLD.github_repository_id,OLD.repository_full_name,OLD.issue_number,OLD.created_at)
    OR NEW.current_version IS NULL
    OR (OLD.current_version IS NOT NULL AND NEW.current_version <> OLD.current_version+1)
  THEN RAISE EXCEPTION 'planner session identity and monotone draft version are immutable'; END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION preserve_planner_receipt() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE resolution_exists boolean;
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.state <> 'pending' OR NEW.lease_owner IS NOT NULL OR NEW.lease_until IS NOT NULL
      OR NEW.lease_epoch <> 0 OR NEW.retry_not_before IS NOT NULL OR NEW.remote_comment_id IS NOT NULL OR NEW.verified_at IS NOT NULL
    THEN RAISE EXCEPTION 'planner receipt must begin pending'; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'planner receipts cannot be deleted'; END IF;
  IF ROW(NEW.id,NEW.tenant_id,NEW.session_id,NEW.attempt_id,NEW.body,NEW.body_hash,NEW.created_at)
    IS DISTINCT FROM ROW(OLD.id,OLD.tenant_id,OLD.session_id,OLD.attempt_id,OLD.body,OLD.body_hash,OLD.created_at)
    OR OLD.state='verified'
  THEN RAISE EXCEPTION 'planner receipt identity is immutable'; END IF;
  -- Acquisition must advance the epoch exactly once and cannot steal a live lease.
  IF NEW.lease_epoch = OLD.lease_epoch + 1 THEN
    IF (OLD.lease_until IS NOT NULL AND OLD.lease_until > clock_timestamp())
      OR (OLD.retry_not_before IS NOT NULL AND OLD.retry_not_before > clock_timestamp())
      OR NEW.lease_owner IS NULL OR NEW.lease_until <= clock_timestamp()
      OR NEW.lease_until > clock_timestamp() + interval '60 seconds'
      OR NEW.state <> (CASE WHEN OLD.state='pending' THEN 'prepared' ELSE OLD.state END)
      OR NEW.retry_not_before IS DISTINCT FROM OLD.retry_not_before
      OR NEW.remote_comment_id IS DISTINCT FROM OLD.remote_comment_id
      OR NEW.verified_at IS DISTINCT FROM OLD.verified_at
    THEN RAISE EXCEPTION 'invalid planner lease claim'; END IF;
  ELSIF NEW.lease_epoch = OLD.lease_epoch THEN
    IF OLD.lease_owner IS NULL OR OLD.lease_until <= clock_timestamp()
      OR (NEW.lease_owner IS NOT NULL AND NEW.lease_owner IS DISTINCT FROM OLD.lease_owner)
      OR (NEW.lease_owner IS NOT NULL AND NEW.lease_until IS DISTINCT FROM OLD.lease_until)
    THEN RAISE EXCEPTION 'invalid planner lease owner'; END IF;
    IF NOT (
      (OLD.state='prepared' AND NEW.state='pending' AND NEW.lease_owner IS NULL AND NEW.retry_not_before IS NOT DISTINCT FROM OLD.retry_not_before)
      OR (OLD.state='prepared' AND NEW.state='sending' AND NEW.lease_owner = OLD.lease_owner AND NEW.retry_not_before IS NOT DISTINCT FROM OLD.retry_not_before)
      OR (OLD.state IN ('sending','uncertain') AND NEW.state='uncertain' AND NEW.lease_owner IS NULL AND NEW.retry_not_before IS NOT DISTINCT FROM OLD.retry_not_before)
      OR (OLD.state IN ('sending','uncertain') AND NEW.state='verified' AND NEW.lease_owner IS NULL AND NEW.retry_not_before IS NOT DISTINCT FROM OLD.retry_not_before)
      OR (OLD.state='sending' AND NEW.state='pending' AND NEW.lease_owner IS NULL AND NEW.retry_not_before IS NOT NULL)
    ) THEN RAISE EXCEPTION 'invalid planner receipt transition'; END IF;
    IF OLD.state='sending' AND NEW.state='pending' THEN
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.planner_send_resolutions WHERE tenant_id=$1 AND receipt_id=$2 AND lease_epoch=$3 AND lease_owner=$4 AND retry_not_before=$5)',TG_TABLE_SCHEMA)
      INTO STRICT resolution_exists USING OLD.tenant_id,OLD.id,OLD.lease_epoch,OLD.lease_owner,NEW.retry_not_before;
      IF NOT resolution_exists THEN RAISE EXCEPTION 'planner send resolution required'; END IF;
    END IF;
  ELSE RAISE EXCEPTION 'invalid planner lease epoch'; END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION validate_planner_send_resolution() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE valid boolean;
BEGIN
  EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.planner_receipts WHERE tenant_id=$1 AND id=$2 AND state=''sending'' AND lease_epoch=$3 AND lease_owner=$4 AND lease_until>clock_timestamp() FOR SHARE)',TG_TABLE_SCHEMA)
    INTO STRICT valid USING NEW.tenant_id,NEW.receipt_id,NEW.lease_epoch,NEW.lease_owner;
  IF NOT valid OR NEW.retry_not_before < clock_timestamp() - interval '1 second'
    OR NEW.retry_not_before > clock_timestamp() + interval '7 days'
    OR (NEW.reason='rate_limited' AND NEW.retry_not_before < clock_timestamp() + interval '59 seconds')
  THEN RAISE EXCEPTION 'invalid planner send resolution'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER validate_send_resolution BEFORE INSERT ON planner_send_resolutions FOR EACH ROW EXECUTE FUNCTION validate_planner_send_resolution();

CREATE TRIGGER planner_sessions_identity BEFORE UPDATE OR DELETE ON planner_sessions FOR EACH ROW EXECUTE FUNCTION preserve_planner_session();
CREATE TRIGGER planner_receipts_identity BEFORE INSERT OR UPDATE OR DELETE ON planner_receipts FOR EACH ROW EXECUTE FUNCTION preserve_planner_receipt();
DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['planner_drafts','planner_attempts','planner_delivery_observations','planner_dry_run_authorizations','planner_ignored_deliveries','planner_send_resolutions','planner_comment_fences'] LOOP
    EXECUTE format('CREATE TRIGGER preserve_record BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION preserve_planner_record()',relation);
  END LOOP;
  FOREACH relation IN ARRAY ARRAY['planner_sessions','planner_drafts','planner_attempts','planner_delivery_observations','planner_dry_run_authorizations','planner_receipts','planner_ignored_deliveries','planner_send_resolutions','planner_comment_fences'] LOOP
    EXECUTE format('CREATE TRIGGER prevent_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION preserve_planner_record()',relation);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',relation);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',relation);
    EXECUTE format('CREATE POLICY ctr_tenant_access ON %I AS PERMISSIVE FOR ALL TO PUBLIC USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id())',relation);
    EXECUTE format('CREATE POLICY ctr_tenant_guard ON %I AS RESTRICTIVE FOR ALL TO PUBLIC USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id())',relation);
  END LOOP;
END $$;
