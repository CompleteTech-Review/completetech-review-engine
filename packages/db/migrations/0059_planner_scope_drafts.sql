-- Structured scope data extends an existing immutable preview version. A seal
-- records that this structured snapshot was posted; it grants no authority.
ALTER TABLE planner_interviews ADD CONSTRAINT planner_interviews_scope_key UNIQUE (id, tenant_id, session_id);
CREATE TABLE planner_scope_drafts (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  draft_id uuid NOT NULL,
  session_id uuid NOT NULL,
  interview_id uuid NOT NULL,
  summary text NOT NULL CHECK (octet_length(summary) BETWEEN 1 AND 65536 AND summary ~ '[^[:space:]]'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, draft_id),
  FOREIGN KEY (draft_id, session_id, tenant_id) REFERENCES planner_drafts(id, session_id, tenant_id),
  FOREIGN KEY (interview_id, tenant_id, session_id) REFERENCES planner_interviews(id, tenant_id, session_id)
);
CREATE TABLE planner_scope_requirements (
  tenant_id uuid NOT NULL REFERENCES tenants(id), draft_id uuid NOT NULL,
  requirement_key text NOT NULL CHECK (octet_length(requirement_key) BETWEEN 1 AND 200 AND requirement_key ~ '[^[:space:]]'),
  description text NOT NULL CHECK (octet_length(description) BETWEEN 1 AND 4000 AND description ~ '[^[:space:]]'),
  source text NOT NULL CHECK (octet_length(source) BETWEEN 1 AND 4000 AND source ~ '[^[:space:]]'),
  status text NOT NULL CHECK (status IN ('decided','proposed','assumption')),
  PRIMARY KEY (tenant_id, draft_id, requirement_key),
  FOREIGN KEY (tenant_id, draft_id) REFERENCES planner_scope_drafts(tenant_id, draft_id)
);
CREATE TABLE planner_scope_recommendations (
  tenant_id uuid NOT NULL REFERENCES tenants(id), draft_id uuid NOT NULL,
  recommendation_key text NOT NULL CHECK (octet_length(recommendation_key) BETWEEN 1 AND 200 AND recommendation_key ~ '[^[:space:]]'),
  specialist_id text NOT NULL CHECK (octet_length(specialist_id) BETWEEN 1 AND 200 AND specialist_id ~ '[^[:space:]]'),
  body text NOT NULL CHECK (octet_length(body) BETWEEN 1 AND 4000 AND body ~ '[^[:space:]]'),
  PRIMARY KEY (tenant_id, draft_id, recommendation_key),
  FOREIGN KEY (tenant_id, draft_id) REFERENCES planner_scope_drafts(tenant_id, draft_id)
);
CREATE TABLE planner_scope_verifier_checks (
  tenant_id uuid NOT NULL REFERENCES tenants(id), draft_id uuid NOT NULL,
  check_key text NOT NULL CHECK (octet_length(check_key) BETWEEN 1 AND 200 AND check_key ~ '[^[:space:]]'),
  verifier text NOT NULL CHECK (octet_length(verifier) BETWEEN 1 AND 200 AND verifier ~ '[^[:space:]]'),
  result text NOT NULL CHECK (octet_length(result) BETWEEN 1 AND 4000 AND result ~ '[^[:space:]]'),
  PRIMARY KEY (tenant_id, draft_id, check_key),
  FOREIGN KEY (tenant_id, draft_id) REFERENCES planner_scope_drafts(tenant_id, draft_id)
);
CREATE TABLE planner_scope_posts (
  tenant_id uuid NOT NULL REFERENCES tenants(id), draft_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('seal','post')),
  comment_id bigint CHECK (comment_id > 0),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  transaction_id bigint NOT NULL DEFAULT txid_current(),
  CHECK ((kind = 'post') = (comment_id IS NOT NULL)),
  PRIMARY KEY (tenant_id, draft_id, kind), UNIQUE (tenant_id, comment_id),
  FOREIGN KEY (tenant_id, draft_id) REFERENCES planner_scope_drafts(tenant_id, draft_id)
);
-- A seal is inserted before external publication. All inserts serialize on the
-- same lock, and the seal must match the immutable preview's complete projection.
-- Callers need SELECT on the preview, scope, children and posts tables.
CREATE FUNCTION validate_planner_scope_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE sealed boolean; posted boolean; matches boolean; seal_tx bigint;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'planner scope mutations require read committed isolation' USING ERRCODE='25001';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('planner-scope:' || NEW.tenant_id::text || ':' || NEW.draft_id::text, 0));
  EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.planner_scope_posts WHERE tenant_id=$1 AND draft_id=$2 AND kind=''seal''), EXISTS (SELECT 1 FROM %I.planner_scope_posts WHERE tenant_id=$1 AND draft_id=$2 AND kind=''post'')',TG_TABLE_SCHEMA,TG_TABLE_SCHEMA)
    INTO sealed,posted USING NEW.tenant_id,NEW.draft_id;
  IF TG_TABLE_NAME <> 'planner_scope_posts' THEN
    IF sealed THEN RAISE EXCEPTION 'sealed planner scope is immutable'; END IF;
  ELSIF NEW.kind = 'post' THEN
    EXECUTE format('SELECT transaction_id FROM %I.planner_scope_posts WHERE tenant_id=$1 AND draft_id=$2 AND kind=''seal''',TG_TABLE_SCHEMA) INTO seal_tx USING NEW.tenant_id,NEW.draft_id;
    IF NOT sealed OR posted OR seal_tx = txid_current() THEN
      RAISE EXCEPTION 'planner scope must be sealed in a committed transaction before posting';
    END IF;
    NEW.transaction_id := txid_current();
  ELSE
    NEW.transaction_id := txid_current();
    IF sealed THEN RAISE EXCEPTION 'planner scope is already sealed'; END IF;
    EXECUTE format($query$
      SELECT d.document_json = jsonb_build_object(
        'interview_id', s.interview_id::text, 'summary', s.summary,
        'requirements', COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'key', r.requirement_key, 'description', r.description, 'source', r.source, 'status', r.status)
          ORDER BY r.requirement_key COLLATE "C") FROM %1$I.planner_scope_requirements r
          WHERE r.tenant_id=s.tenant_id AND r.draft_id=s.draft_id), '[]'::jsonb),
        'recommendations', COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'key', r.recommendation_key, 'specialist_id', r.specialist_id, 'body', r.body)
          ORDER BY r.recommendation_key COLLATE "C") FROM %1$I.planner_scope_recommendations r
          WHERE r.tenant_id=s.tenant_id AND r.draft_id=s.draft_id), '[]'::jsonb),
        'verifier_checks', COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'key', v.check_key, 'verifier', v.verifier, 'result', v.result)
          ORDER BY v.check_key COLLATE "C") FROM %1$I.planner_scope_verifier_checks v
          WHERE v.tenant_id=s.tenant_id AND v.draft_id=s.draft_id), '[]'::jsonb))::text
      FROM %1$I.planner_scope_drafts s JOIN %1$I.planner_drafts d
        ON d.id=s.draft_id AND d.tenant_id=s.tenant_id AND d.session_id=s.session_id
      WHERE s.tenant_id=$1 AND s.draft_id=$2
    $query$,TG_TABLE_SCHEMA) INTO matches USING NEW.tenant_id,NEW.draft_id;
    IF matches IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'planner scope does not match immutable preview';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['planner_scope_drafts','planner_scope_requirements','planner_scope_recommendations','planner_scope_verifier_checks','planner_scope_posts'] LOOP
    EXECUTE format('CREATE TRIGGER preserve_record BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION preserve_planner_record()',relation);
    EXECUTE format('CREATE TRIGGER prevent_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION preserve_planner_record()',relation);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',relation);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',relation);
    EXECUTE format('CREATE POLICY ctr_tenant_access ON %I AS PERMISSIVE FOR ALL TO PUBLIC USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id())',relation);
    EXECUTE format('CREATE POLICY ctr_tenant_guard ON %I AS RESTRICTIVE FOR ALL TO PUBLIC USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id())',relation);
  END LOOP;
  FOREACH relation IN ARRAY ARRAY['planner_scope_requirements','planner_scope_recommendations','planner_scope_verifier_checks','planner_scope_posts'] LOOP
    EXECUTE format('CREATE TRIGGER validate_scope_insert BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION validate_planner_scope_insert()',relation);
  END LOOP;
END $$;
