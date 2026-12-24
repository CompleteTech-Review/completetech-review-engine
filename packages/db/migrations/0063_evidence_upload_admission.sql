-- Operator-provisioned approvals are not populated from token claims. No grants
-- or production credentials are created by this migration.
CREATE TABLE evidence_upload_admission_roles (
  tenant_id uuid NOT NULL REFERENCES tenants(id), role_oid oid NOT NULL, role_name name NOT NULL,
  enabled boolean NOT NULL DEFAULT false, PRIMARY KEY (tenant_id,role_oid)
);
CREATE TABLE evidence_upload_approvals (
  tenant_id uuid NOT NULL, review_run_id uuid NOT NULL, installation_id uuid NOT NULL,
  repository_id uuid NOT NULL, head_sha text NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  workflow_ref text NOT NULL CHECK (length(workflow_ref) BETWEEN 1 AND 512),
  workflow_sha text NOT NULL CHECK (workflow_sha ~ '^[0-9a-f]{40}$'),
  github_run_id text NOT NULL CHECK (github_run_id ~ '^[1-9][0-9]{0,19}$'),
  github_run_attempt text NOT NULL CHECK (github_run_attempt ~ '^[1-9][0-9]{0,9}$'),
  tool_name text NOT NULL CHECK (length(tool_name) BETWEEN 1 AND 128),
  tool_version text NOT NULL CHECK (length(tool_version) BETWEEN 1 AND 128),
  tier smallint NOT NULL CHECK (tier BETWEEN 0 AND 2),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(created_at) AND created_at <= clock_timestamp()),
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at)), enabled boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id,review_run_id),
  FOREIGN KEY (review_run_id,tenant_id) REFERENCES review_runs(id,tenant_id),
  FOREIGN KEY (repository_id,tenant_id) REFERENCES repositories(id,tenant_id),
  FOREIGN KEY (installation_id,tenant_id) REFERENCES installations(id,tenant_id)
);
CREATE TABLE evidence_upload_receipts (
  tenant_id uuid NOT NULL, installation_id uuid NOT NULL,
  token_digest text NOT NULL CHECK (token_digest ~ '^[0-9a-f]{64}$'),
  token_expires_at timestamptz NOT NULL, admitted_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id,token_digest),
  FOREIGN KEY (installation_id,tenant_id) REFERENCES installations(id,tenant_id)
);
CREATE INDEX evidence_upload_receipts_quota ON evidence_upload_receipts(tenant_id,installation_id,admitted_at);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['evidence_upload_admission_roles','evidence_upload_approvals','evidence_upload_receipts'] LOOP
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC',t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY ctr_tenant_access ON %I AS PERMISSIVE FOR ALL TO PUBLIC USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id())',t);
    EXECUTE format('CREATE POLICY ctr_tenant_guard ON %I AS RESTRICTIVE FOR ALL TO PUBLIC USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id())',t);
  END LOOP;
END $$;
CREATE FUNCTION evidence_upload_owner_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_roles r ON r.oid=c.relowner WHERE c.oid=TG_RELID AND r.rolname=current_user)
     AND NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper) THEN
    RAISE EXCEPTION 'upload admission authority requires owner' USING ERRCODE='42501';
  END IF;
  IF TG_TABLE_NAME='evidence_upload_approvals' AND TG_OP='UPDATE' THEN
    IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'upload approval creation time is immutable' USING ERRCODE='23514';
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER evidence_upload_role_guard BEFORE INSERT OR UPDATE OR DELETE ON evidence_upload_admission_roles FOR EACH ROW EXECUTE FUNCTION evidence_upload_owner_guard();
CREATE TRIGGER evidence_upload_approval_guard BEFORE INSERT OR UPDATE OR DELETE ON evidence_upload_approvals FOR EACH ROW EXECUTE FUNCTION evidence_upload_owner_guard();
CREATE TRIGGER evidence_upload_receipt_guard BEFORE INSERT OR UPDATE OR DELETE ON evidence_upload_receipts FOR EACH ROW EXECUTE FUNCTION evidence_upload_owner_guard();
CREATE TRIGGER evidence_upload_role_truncate BEFORE TRUNCATE ON evidence_upload_admission_roles FOR EACH STATEMENT EXECUTE FUNCTION evidence_upload_owner_guard();
CREATE TRIGGER evidence_upload_approval_truncate BEFORE TRUNCATE ON evidence_upload_approvals FOR EACH STATEMENT EXECUTE FUNCTION evidence_upload_owner_guard();
CREATE TRIGGER evidence_upload_receipt_truncate BEFORE TRUNCATE ON evidence_upload_receipts FOR EACH STATEMENT EXECUTE FUNCTION evidence_upload_owner_guard();

-- p is prepared exclusively from verified GitHub OIDC claims. The caller maps the
-- numeric repository ID to a tenant using server-owned configuration.
CREATE FUNCTION evidence_upload_consume(p_tenant uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE a record; r record; i record; lifecycle record; pr record; actor oid; instant timestamptz; retention_deadline timestamptz; n bigint;
BEGIN
  PERFORM pg_catalog.set_config('search_path', pg_catalog.format('pg_catalog, %I, pg_temp', (pg_catalog.current_schemas(false))[1]), true);
  IF current_setting('transaction_isolation') <> 'read committed' OR tenant_context_id() IS DISTINCT FROM p_tenant THEN RAISE EXCEPTION 'invalid admission transaction'; END IF;
  SELECT oid INTO actor FROM pg_roles WHERE rolname=session_user AND rolcanlogin;
  PERFORM 1 FROM evidence_upload_admission_roles WHERE tenant_id=p_tenant AND role_oid=actor AND role_name=session_user AND enabled FOR SHARE;
  IF NOT FOUND THEN RETURN '{"status":"denied"}'::jsonb; END IF;
  SELECT * INTO a FROM evidence_upload_approvals WHERE tenant_id=p_tenant AND review_run_id=(p->>'reviewRunId')::uuid FOR SHARE;
  IF NOT FOUND THEN RETURN '{"status":"denied"}'::jsonb; END IF;
  SELECT * INTO i FROM installations WHERE tenant_id=p_tenant AND id=a.installation_id AND app_namespace='review' AND suspended_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN '{"status":"denied"}'::jsonb; END IF;
  SELECT * INTO lifecycle FROM installation_lifecycle_state WHERE tenant_id=p_tenant AND installation_id=i.id AND state='active' FOR SHARE;
  IF NOT FOUND THEN RETURN '{"status":"denied"}'::jsonb; END IF;
  SELECT repo.*, org.github_org_id INTO r FROM repositories repo JOIN organizations org ON (org.id,org.tenant_id)=(repo.organization_id,repo.tenant_id)
    JOIN repository_installation_bindings b ON (b.tenant_id,b.repository_id,b.installation_id,b.app_namespace)=(repo.tenant_id,repo.id,i.id,'review')
    WHERE repo.tenant_id=p_tenant AND repo.id=a.repository_id AND NOT repo.archived FOR SHARE OF repo,org,b;
  IF NOT FOUND THEN RETURN '{"status":"denied"}'::jsonb; END IF;
  SELECT rr.*, pull.state INTO pr FROM review_runs rr JOIN pull_requests pull ON (pull.id,pull.tenant_id)=(rr.pull_request_id,rr.tenant_id)
    WHERE rr.tenant_id=p_tenant AND rr.id=a.review_run_id AND rr.repository_id=r.id AND rr.head_sha=a.head_sha AND pull.state='open'
      AND rr.status IN ('admitted','queued','running','verifying','awaiting_developer') FOR SHARE OF rr,pull;
  IF NOT FOUND THEN RETURN '{"status":"denied"}'::jsonb; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ctr-upload-token:'||p_tenant::text||':'||(p->>'tokenDigest'),0));
  PERFORM pg_advisory_xact_lock(hashtextextended('ctr-upload:'||p_tenant::text||':'||i.id::text,0));
  instant := clock_timestamp();
  retention_deadline := LEAST(a.expires_at, a.created_at + interval '720 hours');
  IF NOT a.enabled OR NOT isfinite(a.created_at) OR a.created_at>instant OR NOT isfinite(a.expires_at) OR retention_deadline<=instant OR (p->>'expiresAt')::double precision <= extract(epoch FROM instant)
    OR p->>'repository' IS DISTINCT FROM r.full_name OR p->>'repositoryId' IS DISTINCT FROM r.github_repo_id::text
    OR p->>'repositoryOwnerId' IS DISTINCT FROM r.github_org_id::text OR p->>'workflowRef' IS DISTINCT FROM a.workflow_ref
    OR p->>'workflowSha' IS DISTINCT FROM a.workflow_sha OR p->>'eventName' IS DISTINCT FROM 'push'
    OR p->>'sha' IS DISTINCT FROM a.head_sha OR p->>'runId' IS DISTINCT FROM a.github_run_id
    OR p->>'runAttempt' IS DISTINCT FROM a.github_run_attempt THEN RETURN '{"status":"denied"}'::jsonb; END IF;
  -- Expired receipts may be removed only after both replay and rate windows end.
  DELETE FROM evidence_upload_receipts WHERE tenant_id=p_tenant AND installation_id=i.id AND token_expires_at<=instant AND admitted_at<=instant-interval '1 minute';
  IF EXISTS (SELECT 1 FROM evidence_upload_receipts WHERE tenant_id=p_tenant AND token_digest=p->>'tokenDigest') THEN RETURN '{"status":"replay"}'::jsonb; END IF;
  SELECT count(*) INTO n FROM evidence_upload_receipts WHERE tenant_id=p_tenant AND installation_id=i.id AND admitted_at>instant-interval '1 minute';
  IF n>=60 THEN RETURN '{"status":"rate_limited"}'::jsonb; END IF;
  INSERT INTO evidence_upload_receipts VALUES(p_tenant,i.id,p->>'tokenDigest',to_timestamp((p->>'expiresAt')::double precision),instant);
  RETURN jsonb_build_object('status','accepted','tenantId',p_tenant,'installationId',i.id,'headSha',a.head_sha,'expiresAt',to_char(retention_deadline AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'provenance',jsonb_build_object('toolName',a.tool_name,'toolVersion',a.tool_version,'tier',a.tier));
END $$;
DO $$ BEGIN EXECUTE format('ALTER FUNCTION evidence_upload_consume(uuid,jsonb) SET search_path = %I',current_schema()); END $$;
REVOKE ALL ON FUNCTION evidence_upload_consume(uuid,jsonb) FROM PUBLIC;
