-- Planning evidence is caller attestation, never proof of remote authorization.
CREATE TABLE planner_manifests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id),
  session_id uuid NOT NULL, draft_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id, tenant_id), UNIQUE (id, tenant_id, session_id, draft_id),
  FOREIGN KEY (draft_id, session_id, tenant_id) REFERENCES planner_drafts(id, session_id, tenant_id)
);
CREATE TABLE planner_plan_items (
  tenant_id uuid NOT NULL REFERENCES tenants(id), manifest_id uuid NOT NULL,
  item_key text NOT NULL CHECK (octet_length(item_key) BETWEEN 1 AND 200 AND item_key ~ '[^[:space:]]'),
  position integer NOT NULL CHECK (position > 0),
  action text NOT NULL CHECK (action IN ('create','update','no_op')),
  expected_digest text NOT NULL CHECK (expected_digest ~ '^[0-9a-f]{64}$'),
  expected_object_id text CHECK (octet_length(expected_object_id) BETWEEN 1 AND 500 AND expected_object_id ~ '[^[:space:]]'),
  CHECK ((action = 'create') = (expected_object_id IS NULL)),
  PRIMARY KEY (tenant_id, manifest_id, item_key), UNIQUE (tenant_id, manifest_id, position),
  FOREIGN KEY (manifest_id, tenant_id) REFERENCES planner_manifests(id, tenant_id)
);
CREATE TABLE planner_manifest_seals (
  tenant_id uuid NOT NULL REFERENCES tenants(id), manifest_id uuid NOT NULL,
  transaction_id bigint NOT NULL DEFAULT txid_current(), created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, manifest_id), FOREIGN KEY (manifest_id, tenant_id) REFERENCES planner_manifests(id, tenant_id)
);
CREATE TABLE planner_plan_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id),
  manifest_id uuid NOT NULL, session_id uuid NOT NULL, draft_id uuid NOT NULL,
  actor_id bigint NOT NULL CHECK (actor_id > 0),
  permission text NOT NULL CHECK (permission IN ('admin','maintain','write')),
  permission_source text NOT NULL CHECK (permission_source = 'github_live'),
  permission_checked_at timestamptz NOT NULL,
  transaction_id bigint NOT NULL DEFAULT txid_current(), created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id, tenant_id, manifest_id),
  FOREIGN KEY (manifest_id, tenant_id, session_id, draft_id) REFERENCES planner_manifests(id, tenant_id, session_id, draft_id),
  FOREIGN KEY (tenant_id, manifest_id) REFERENCES planner_manifest_seals(tenant_id, manifest_id)
);
CREATE TABLE planner_write_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id),
  manifest_id uuid NOT NULL, approval_id uuid NOT NULL,
  actor_id bigint NOT NULL CHECK (actor_id > 0),
  permission text NOT NULL CHECK (permission IN ('admin','maintain','write')),
  permission_source text NOT NULL CHECK (permission_source = 'github_live'),
  permission_checked_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id, tenant_id), UNIQUE (id, tenant_id, manifest_id),
  FOREIGN KEY (approval_id, tenant_id, manifest_id) REFERENCES planner_plan_approvals(id, tenant_id, manifest_id)
);
CREATE TABLE planner_write_receipt_items (
  tenant_id uuid NOT NULL REFERENCES tenants(id), receipt_id uuid NOT NULL, manifest_id uuid NOT NULL,
  item_key text NOT NULL, object_id text NOT NULL CHECK (octet_length(object_id) BETWEEN 1 AND 500 AND object_id ~ '[^[:space:]]'),
  observed_digest text NOT NULL CHECK (observed_digest ~ '^[0-9a-f]{64}$'),
  observed_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, receipt_id, item_key), UNIQUE (tenant_id, receipt_id, object_id),
  FOREIGN KEY (receipt_id, tenant_id, manifest_id) REFERENCES planner_write_receipts(id, tenant_id, manifest_id),
  FOREIGN KEY (tenant_id, manifest_id, item_key) REFERENCES planner_plan_items(tenant_id, manifest_id, item_key)
);
CREATE TABLE planner_write_receipt_completions (
  tenant_id uuid NOT NULL REFERENCES tenants(id), receipt_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY (tenant_id, receipt_id),
  FOREIGN KEY (receipt_id, tenant_id) REFERENCES planner_write_receipts(id, tenant_id)
);
-- Each item insertion and its seal share a lock. Read committed is necessary
-- because waiters must observe commits made while they waited for that lock.
CREATE FUNCTION validate_planning_evidence() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE found boolean; seal_tx bigint; n bigint; max_position integer;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'planning evidence requires read committed isolation' USING ERRCODE='25001';
  END IF;
  IF TG_TABLE_NAME = 'planner_manifests' THEN
    EXECUTE format('SELECT transaction_id FROM %I.planner_scope_posts WHERE tenant_id=$1 AND draft_id=$2 AND kind=''seal''',TG_TABLE_SCHEMA)
      INTO seal_tx USING NEW.tenant_id, NEW.draft_id;
    IF seal_tx IS NULL OR seal_tx = txid_current() THEN
      RAISE EXCEPTION 'manifest requires a committed scope seal';
    END IF;
  ELSIF TG_TABLE_NAME IN ('planner_plan_items','planner_manifest_seals') THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('planner-manifest:' || NEW.tenant_id::text || ':' || NEW.manifest_id::text,0));
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.planner_manifest_seals WHERE tenant_id=$1 AND manifest_id=$2)',TG_TABLE_SCHEMA)
      INTO found USING NEW.tenant_id,NEW.manifest_id;
    IF found THEN RAISE EXCEPTION 'manifest is sealed'; END IF;
    IF TG_TABLE_NAME = 'planner_manifest_seals' THEN
      EXECUTE format('SELECT count(*),max(position) FROM %I.planner_plan_items WHERE tenant_id=$1 AND manifest_id=$2',TG_TABLE_SCHEMA)
        INTO n,max_position USING NEW.tenant_id,NEW.manifest_id;
      IF n = 0 OR n <> max_position THEN RAISE EXCEPTION 'manifest requires a nonempty contiguous item set'; END IF;
      NEW.transaction_id := txid_current();
    END IF;
  ELSIF TG_TABLE_NAME = 'planner_plan_approvals' THEN
    EXECUTE format('SELECT transaction_id FROM %I.planner_manifest_seals WHERE tenant_id=$1 AND manifest_id=$2',TG_TABLE_SCHEMA)
      INTO seal_tx USING NEW.tenant_id,NEW.manifest_id;
    IF seal_tx IS NULL OR seal_tx = txid_current() THEN RAISE EXCEPTION 'approval requires a committed manifest seal'; END IF;
    NEW.transaction_id := txid_current();
  ELSIF TG_TABLE_NAME = 'planner_write_receipts' THEN
    EXECUTE format('SELECT transaction_id FROM %I.planner_plan_approvals WHERE tenant_id=$1 AND id=$2 AND manifest_id=$3',TG_TABLE_SCHEMA)
      INTO seal_tx USING NEW.tenant_id,NEW.approval_id,NEW.manifest_id;
    IF seal_tx IS NULL OR seal_tx = txid_current() THEN RAISE EXCEPTION 'receipt requires a committed approval'; END IF;
  ELSIF TG_TABLE_NAME IN ('planner_write_receipt_items','planner_write_receipt_completions') THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('planner-receipt:' || NEW.tenant_id::text || ':' || NEW.receipt_id::text,0));
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.planner_write_receipt_completions WHERE tenant_id=$1 AND receipt_id=$2)',TG_TABLE_SCHEMA)
      INTO found USING NEW.tenant_id,NEW.receipt_id;
    IF found THEN RAISE EXCEPTION 'receipt is complete'; END IF;
    IF TG_TABLE_NAME = 'planner_write_receipt_items' THEN
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.planner_plan_items WHERE tenant_id=$1 AND manifest_id=$2 AND item_key=$3 AND expected_digest=$4 AND (action=''create'' OR expected_object_id=$5))',TG_TABLE_SCHEMA)
        INTO found USING NEW.tenant_id,NEW.manifest_id,NEW.item_key,NEW.observed_digest,NEW.object_id;
      IF NOT found THEN RAISE EXCEPTION 'readback does not match planned item'; END IF;
    ELSE
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM %1$I.planner_write_receipts r WHERE r.tenant_id=$1 AND r.id=$2 AND NOT EXISTS (SELECT 1 FROM %1$I.planner_plan_items p WHERE p.tenant_id=r.tenant_id AND p.manifest_id=r.manifest_id AND NOT EXISTS (SELECT 1 FROM %1$I.planner_write_receipt_items i WHERE i.tenant_id=r.tenant_id AND i.receipt_id=r.id AND i.manifest_id=p.manifest_id AND i.item_key=p.item_key)))',TG_TABLE_SCHEMA)
        INTO found USING NEW.tenant_id,NEW.receipt_id;
      IF NOT found THEN RAISE EXCEPTION 'receipt requires all planned readbacks'; END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['planner_manifests','planner_plan_items','planner_manifest_seals','planner_plan_approvals','planner_write_receipts','planner_write_receipt_items','planner_write_receipt_completions'] LOOP
    EXECUTE format('CREATE TRIGGER validate_planning_evidence BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION validate_planning_evidence()',relation);
    EXECUTE format('CREATE TRIGGER preserve_record BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION preserve_planner_record()',relation);
    EXECUTE format('CREATE TRIGGER prevent_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION preserve_planner_record()',relation);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',relation);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',relation);
    EXECUTE format('CREATE POLICY ctr_tenant_access ON %I AS PERMISSIVE FOR ALL TO PUBLIC USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id())',relation);
    EXECUTE format('CREATE POLICY ctr_tenant_guard ON %I AS RESTRICTIVE FOR ALL TO PUBLIC USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id())',relation);
  END LOOP;
END $$;
