-- Hold exclusive locks while the migration owner performs cross-tenant validation.
ALTER TABLE installations NO FORCE ROW LEVEL SECURITY;
ALTER TABLE repositories NO FORCE ROW LEVEL SECURITY;
-- Explicit operator-configured identity. Legacy app_slug is not authentication.
ALTER TABLE installations ADD COLUMN app_namespace text CHECK (app_namespace IN ('review', 'planner'));
ALTER TABLE installations ADD COLUMN github_app_id bigint CHECK (github_app_id > 0);
ALTER TABLE installations ADD CONSTRAINT installations_app_identity_pair CHECK ((app_namespace IS NULL) = (github_app_id IS NULL));
ALTER TABLE installations DROP CONSTRAINT installations_tenant_id_github_installation_id_key;
ALTER TABLE installations ADD CONSTRAINT installations_tenant_app_github_key UNIQUE (tenant_id, app_namespace, github_installation_id);
CREATE UNIQUE INDEX installations_legacy_github_key ON installations(tenant_id, github_installation_id) WHERE app_namespace IS NULL;
ALTER TABLE installations ADD CONSTRAINT installations_identity_key UNIQUE (id, tenant_id, app_namespace, github_app_id);

-- A repository can be granted independently to both apps without duplicating its
-- tenant identity or changing the legacy primary installation relationship.
ALTER TABLE repositories ADD CONSTRAINT repositories_org_binding_key UNIQUE(id, organization_id, tenant_id);
CREATE TABLE repository_installation_bindings (
  tenant_id uuid NOT NULL,
  repository_id uuid NOT NULL,
  installation_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  app_namespace text NOT NULL CHECK (app_namespace IN ('review','planner')),
  github_app_id bigint NOT NULL,
  PRIMARY KEY (tenant_id, repository_id, app_namespace),
  FOREIGN KEY (repository_id, organization_id, tenant_id) REFERENCES repositories(id, organization_id, tenant_id),
  FOREIGN KEY (installation_id, organization_id, tenant_id) REFERENCES installations(id, organization_id, tenant_id),
  FOREIGN KEY (installation_id, tenant_id, app_namespace, github_app_id) REFERENCES installations(id, tenant_id, app_namespace, github_app_id)
);
ALTER TABLE repository_installation_bindings ENABLE ROW LEVEL SECURITY;
ALTER TABLE repository_installation_bindings FORCE ROW LEVEL SECURITY;
CREATE POLICY ctr_tenant_access ON repository_installation_bindings AS PERMISSIVE FOR ALL TO PUBLIC USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id());
CREATE POLICY ctr_tenant_guard ON repository_installation_bindings AS RESTRICTIVE FOR ALL TO PUBLIC USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id());
CREATE FUNCTION repository_installation_operator_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles r JOIN pg_catalog.pg_class c ON c.oid=TG_RELID WHERE r.rolname=current_user AND (r.rolsuper OR r.oid=c.relowner))
  THEN RAISE EXCEPTION 'repository installation bindings require operator provisioning' USING ERRCODE='42501'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
CREATE TRIGGER repository_installation_operator_guard BEFORE INSERT OR UPDATE OR DELETE ON repository_installation_bindings FOR EACH ROW EXECUTE FUNCTION repository_installation_operator_guard();

ALTER TABLE webhook_deliveries DROP CONSTRAINT webhook_deliveries_delivery_id_key;
ALTER TABLE delivery_reconciliations ADD COLUMN app_slug text;
-- ALTER TABLE holds exclusive locks until migration commit. Permit the migration
-- owner alone to backfill existing rows, then restore FORCE in the same transaction.
ALTER TABLE webhook_deliveries NO FORCE ROW LEVEL SECURITY;
ALTER TABLE delivery_reconciliations NO FORCE ROW LEVEL SECURITY;
UPDATE delivery_reconciliations r SET app_slug = d.app_slug FROM webhook_deliveries d WHERE d.tenant_id = r.tenant_id AND d.delivery_id = r.delivery_id;
ALTER TABLE delivery_reconciliations ALTER COLUMN app_slug SET NOT NULL;
ALTER TABLE delivery_reconciliations DROP CONSTRAINT delivery_reconciliations_tenant_id_delivery_id_fkey;
ALTER TABLE webhook_deliveries DROP CONSTRAINT webhook_deliveries_tenant_id_delivery_id_key;
ALTER TABLE webhook_deliveries ADD CONSTRAINT webhook_deliveries_app_delivery_key UNIQUE (app_slug, delivery_id);
-- GUID spelling is case-insensitive, including legacy rows whose bytes are absent.
-- Refuse a preexisting ambiguous case collision rather than inventing provenance.
-- Materialize normalization so the restricted FORCE-RLS role can use direct
-- equality as an index condition. A non-leakproof lower(text) expression cannot
-- be pushed ahead of the tenant security barrier. Preserve legacy non-GUID text
-- verbatim, with NULL normalized identity rather than manufacturing a GUID.
ALTER TABLE webhook_deliveries ADD COLUMN delivery_guid uuid GENERATED ALWAYS AS
  (CASE WHEN delivery_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN delivery_id::uuid ELSE NULL END) STORED;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM webhook_deliveries WHERE delivery_guid IS NOT NULL
    GROUP BY app_slug, delivery_guid HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'cannot migrate webhook deliveries: case-insensitive GUID collision within app';
  END IF;
END $$;
CREATE UNIQUE INDEX webhook_deliveries_app_guid_key ON webhook_deliveries(app_slug, delivery_guid);
ALTER TABLE webhook_deliveries ADD CONSTRAINT webhook_deliveries_tenant_app_delivery_key UNIQUE (tenant_id, app_slug, delivery_id);
ALTER TABLE delivery_reconciliations ADD CONSTRAINT delivery_reconciliations_app_delivery_fk FOREIGN KEY (tenant_id, app_slug, delivery_id) REFERENCES webhook_deliveries (tenant_id, app_slug, delivery_id) ON DELETE CASCADE;
ALTER TABLE webhook_deliveries ADD COLUMN installation_id uuid;
ALTER TABLE webhook_deliveries ADD COLUMN github_app_id bigint;
ALTER TABLE webhook_deliveries ADD COLUMN raw_body bytea;
ALTER TABLE webhook_deliveries ADD COLUMN raw_sha256 text CHECK (raw_sha256 ~ '^[a-f0-9]{64}$');
ALTER TABLE webhook_deliveries ADD COLUMN retained_headers jsonb;
ALTER TABLE webhook_deliveries ADD COLUMN key_generation text CHECK (key_generation IN ('current', 'previous'));
ALTER TABLE webhook_deliveries ADD CONSTRAINT webhook_deliveries_raw_contract CHECK (
  (raw_body IS NULL AND raw_sha256 IS NULL AND retained_headers IS NULL AND key_generation IS NULL AND installation_id IS NULL AND github_app_id IS NULL)
  OR (raw_body IS NOT NULL AND octet_length(raw_body) <= 25000000 AND raw_sha256 IS NOT NULL AND retained_headers IS NOT NULL AND key_generation IS NOT NULL AND installation_id IS NOT NULL AND github_app_id IS NOT NULL AND signature_valid));
ALTER TABLE webhook_deliveries ADD CONSTRAINT webhook_deliveries_installation_fk FOREIGN KEY (installation_id, tenant_id, app_slug, github_app_id) REFERENCES installations (id, tenant_id, app_namespace, github_app_id);
ALTER TABLE webhook_deliveries ADD CONSTRAINT webhook_deliveries_outbox_binding UNIQUE (id, tenant_id, installation_id, app_slug);

CREATE TABLE webhook_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  delivery_id uuid NOT NULL,
  installation_id uuid NOT NULL,
  app_namespace text NOT NULL CHECK (app_namespace IN ('review', 'planner')),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'queued')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_owner uuid,
  lease_epoch bigint NOT NULL DEFAULT 0 CHECK (lease_epoch >= 0),
  lease_until timestamptz,
  last_outcome text CHECK (last_outcome IN ('failed', 'unknown')),
  created_at timestamptz NOT NULL DEFAULT now(),
  queued_at timestamptz,
  UNIQUE (delivery_id),
  FOREIGN KEY (delivery_id, tenant_id, installation_id, app_namespace) REFERENCES webhook_deliveries (id, tenant_id, installation_id, app_slug),
  CHECK ((lease_owner IS NULL) = (lease_until IS NULL)),
  CHECK ((state = 'queued') = (queued_at IS NOT NULL))
);
CREATE INDEX webhook_outbox_due_idx ON webhook_outbox(next_attempt_at, id) WHERE state = 'pending';
ALTER TABLE webhook_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY ctr_tenant_access ON webhook_outbox AS PERMISSIVE FOR ALL TO PUBLIC USING (tenant_id = tenant_context_id()) WITH CHECK (tenant_id = tenant_context_id());
CREATE POLICY ctr_tenant_guard ON webhook_outbox AS RESTRICTIVE FOR ALL TO PUBLIC USING (tenant_id = tenant_context_id()) WITH CHECK (tenant_id = tenant_context_id());

-- These contain routing metadata only. Runtime tenant roles receive no grants.
CREATE TABLE webhook_installation_routes (
  app_namespace text NOT NULL,
  github_app_id bigint NOT NULL,
  github_installation_id bigint NOT NULL,
  routing_tenant uuid NOT NULL,
  installation_id uuid NOT NULL,
  PRIMARY KEY (app_namespace, github_installation_id),
  FOREIGN KEY (installation_id, routing_tenant, app_namespace, github_app_id) REFERENCES installations(id, tenant_id, app_namespace, github_app_id) ON DELETE CASCADE
);
CREATE TABLE webhook_dispatch_routes (
  reference_id uuid PRIMARY KEY REFERENCES webhook_outbox(id) ON DELETE CASCADE,
  routing_tenant uuid NOT NULL,
  due_at timestamptz NOT NULL
);
CREATE INDEX webhook_dispatch_routes_due_idx ON webhook_dispatch_routes(due_at, reference_id);
REVOKE ALL ON webhook_installation_routes, webhook_dispatch_routes FROM PUBLIC;

-- Explicitly qualified relations and fixed search paths; trigger entry points
-- are not directly callable by either runtime credential.
CREATE FUNCTION webhook_installation_route_sync() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    EXECUTE pg_catalog.format('DELETE FROM %I.webhook_installation_routes WHERE installation_id=$1', TG_TABLE_SCHEMA) USING OLD.id;
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.app_namespace IS NOT NULL AND NEW.suspended_at IS NULL THEN
    EXECUTE pg_catalog.format('INSERT INTO %I.webhook_installation_routes VALUES ($1,$2,$3,$4,$5)', TG_TABLE_SCHEMA)
      USING NEW.app_namespace, NEW.github_app_id, NEW.github_installation_id, NEW.tenant_id, NEW.id;
  END IF;
  RETURN NULL;
END $$;
CREATE FUNCTION webhook_dispatch_route_sync() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    EXECUTE pg_catalog.format('DELETE FROM %I.webhook_dispatch_routes WHERE reference_id=$1', TG_TABLE_SCHEMA) USING OLD.id;
  ELSIF NEW.state='queued' THEN
    EXECUTE pg_catalog.format('DELETE FROM %I.webhook_dispatch_routes WHERE reference_id=$1', TG_TABLE_SCHEMA) USING NEW.id;
  ELSE
    EXECUTE pg_catalog.format('INSERT INTO %I.webhook_dispatch_routes VALUES ($1,$2,$3) ON CONFLICT (reference_id) DO UPDATE SET due_at=EXCLUDED.due_at', TG_TABLE_SCHEMA)
      USING NEW.id, NEW.tenant_id, GREATEST(NEW.next_attempt_at,COALESCE(NEW.lease_until,NEW.next_attempt_at));
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION webhook_installation_route_sync(), webhook_dispatch_route_sync() FROM PUBLIC;
-- Only the installation table owner or a superuser can author routing identity.
-- This holds even if a tenant credential accidentally has broad table DML grants.
CREATE FUNCTION webhook_installation_identity_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE changed boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN changed := OLD.app_namespace IS NOT NULL;
  ELSIF TG_OP = 'INSERT' THEN changed := NEW.app_namespace IS NOT NULL;
  ELSE changed := ROW(NEW.app_namespace, NEW.github_app_id, NEW.github_installation_id, NEW.tenant_id, NEW.organization_id, NEW.id, NEW.suspended_at)
    IS DISTINCT FROM ROW(OLD.app_namespace, OLD.github_app_id, OLD.github_installation_id, OLD.tenant_id, OLD.organization_id, OLD.id, OLD.suspended_at); END IF;
  IF changed AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles r JOIN pg_catalog.pg_class c ON c.oid = TG_RELID
    WHERE r.rolname = current_user AND (r.rolsuper OR r.oid = c.relowner)
  ) THEN RAISE EXCEPTION 'installation routing identity requires operator provisioning' USING ERRCODE = '42501'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
CREATE TRIGGER webhook_installation_identity_guard BEFORE INSERT OR UPDATE OR DELETE ON installations FOR EACH ROW EXECUTE FUNCTION webhook_installation_identity_guard();
CREATE TRIGGER webhook_installation_route_sync AFTER INSERT OR UPDATE OR DELETE ON installations FOR EACH ROW EXECUTE FUNCTION webhook_installation_route_sync();
CREATE TRIGGER webhook_dispatch_route_sync AFTER INSERT OR UPDATE OR DELETE ON webhook_outbox FOR EACH ROW EXECUTE FUNCTION webhook_dispatch_route_sync();

-- NULL creation status denotes a predecessor row, whose original status and
-- key provenance were never recorded. New rows retain their insertion identity.
ALTER TABLE delivery_reconciliations ADD COLUMN reconciliation_creation_status text;
ALTER TABLE delivery_reconciliations ADD COLUMN reconciliation_keyless boolean;
CREATE UNIQUE INDEX delivery_reconciliations_keyless_identity_idx
  ON delivery_reconciliations (tenant_id, app_slug, delivery_id, reconciliation_creation_status)
  WHERE reconciliation_keyless;

CREATE FUNCTION assign_app_reconciliation_key() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  existing record;
  old_key text;
  keyless boolean := NEW.idempotency_key IS NULL;
  selected_old boolean := false;
  candidate_base text;
  attempt integer;
BEGIN
  NEW.reconciliation_creation_status := NEW.status;
  NEW.reconciliation_keyless := keyless;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    pg_catalog.jsonb_build_array(TG_TABLE_SCHEMA, NEW.tenant_id, NEW.app_slug, NEW.delivery_id, NEW.status)::text, 0));
  IF keyless THEN
    -- A recorded choice always wins over an explicit old-format key inserted later.
    EXECUTE pg_catalog.format('SELECT idempotency_key FROM %I.delivery_reconciliations WHERE tenant_id=$1 AND app_slug=$2 AND delivery_id=$3 AND reconciliation_creation_status=$4 AND reconciliation_keyless', TG_TABLE_SCHEMA)
      INTO NEW.idempotency_key USING NEW.tenant_id, NEW.app_slug, NEW.delivery_id, NEW.status;
    IF NEW.idempotency_key IS NULL THEN
      old_key := 'db:reconciliation:' || NEW.tenant_id::text || ':' || NEW.delivery_id || ':' || NEW.status;
      -- This is the predecessor's exact-key convention, not a provenance claim.
      EXECUTE pg_catalog.format('SELECT idempotency_key FROM %I.delivery_reconciliations WHERE tenant_id=$1 AND app_slug=$2 AND delivery_id=$3 AND idempotency_key=$4 AND (reconciliation_creation_status IS NULL OR reconciliation_creation_status=$5)', TG_TABLE_SCHEMA)
        INTO NEW.idempotency_key USING NEW.tenant_id, NEW.app_slug, NEW.delivery_id, old_key, NEW.status;
      selected_old := NEW.idempotency_key IS NOT NULL;
    END IF;
    IF NEW.idempotency_key IS NULL THEN
      candidate_base := 'db:reconciliation:v3:' ||
        pg_catalog.jsonb_build_array(NEW.tenant_id::text, NEW.app_slug, NEW.delivery_id, NEW.status)::text;
      -- Explicit keys occupy the same unrestricted namespace. Lock each candidate
      -- before inspecting it so an explicit insert cannot race allocation.
      FOR attempt IN 0..15 LOOP
        NEW.idempotency_key := candidate_base || CASE WHEN attempt = 0 THEN '' ELSE ':' || attempt::text END;
        PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
          pg_catalog.jsonb_build_array(TG_TABLE_SCHEMA, NEW.tenant_id, NEW.idempotency_key)::text, 1));
        EXECUTE pg_catalog.format('SELECT idempotency_key FROM %I.delivery_reconciliations WHERE tenant_id=$1 AND idempotency_key=$2', TG_TABLE_SCHEMA)
          INTO old_key USING NEW.tenant_id, NEW.idempotency_key;
        EXIT WHEN old_key IS NULL;
        NEW.idempotency_key := NULL;
      END LOOP;
      IF NEW.idempotency_key IS NULL THEN
        RAISE EXCEPTION 'reconciliation key allocation exhausted after 16 candidates' USING ERRCODE='23505';
      END IF;
    END IF;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    pg_catalog.jsonb_build_array(TG_TABLE_SCHEMA, NEW.tenant_id, NEW.idempotency_key)::text, 1));
  EXECUTE pg_catalog.format('SELECT app_slug, delivery_id, reconciliation_creation_status, reconciliation_keyless FROM %I.delivery_reconciliations WHERE tenant_id=$1 AND idempotency_key=$2', TG_TABLE_SCHEMA)
    INTO existing USING NEW.tenant_id, NEW.idempotency_key;
  IF existing.app_slug IS NOT NULL AND (ROW(existing.app_slug, existing.delivery_id)
      IS DISTINCT FROM ROW(NEW.app_slug, NEW.delivery_id)
      OR (existing.reconciliation_creation_status IS NOT NULL AND existing.reconciliation_creation_status IS DISTINCT FROM NEW.status)
      OR (keyless AND NOT selected_old AND existing.reconciliation_keyless IS DISTINCT FROM true)
      OR (NOT keyless AND existing.reconciliation_keyless IS TRUE)) THEN
    RAISE EXCEPTION 'reconciliation idempotency key belongs to another identity' USING ERRCODE='23505';
  END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION preserve_reconciliation_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.tenant_id, NEW.app_slug, NEW.delivery_id, NEW.reconciliation_creation_status, NEW.reconciliation_keyless)
     IS DISTINCT FROM ROW(OLD.tenant_id, OLD.app_slug, OLD.delivery_id, OLD.reconciliation_creation_status, OLD.reconciliation_keyless) THEN
    RAISE EXCEPTION 'reconciliation identity is immutable';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER delivery_reconciliations_assign_key ON delivery_reconciliations;
CREATE TRIGGER delivery_reconciliations_assign_key BEFORE INSERT ON delivery_reconciliations FOR EACH ROW EXECUTE FUNCTION assign_app_reconciliation_key();
CREATE TRIGGER delivery_reconciliations_identity_immutable BEFORE UPDATE ON delivery_reconciliations FOR EACH ROW EXECUTE FUNCTION preserve_reconciliation_identity();

CREATE FUNCTION preserve_webhook_acceptance() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.raw_body IS NOT NULL THEN RAISE EXCEPTION 'retained webhook acceptance cannot be deleted'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.raw_body IS NOT NULL AND ROW(NEW.id,NEW.tenant_id,NEW.app_slug,NEW.delivery_id,NEW.event,NEW.action,NEW.payload,NEW.signature_valid,NEW.installation_id,NEW.github_app_id,NEW.raw_body,NEW.raw_sha256,NEW.retained_headers,NEW.key_generation,NEW.received_at)
    IS DISTINCT FROM ROW(OLD.id,OLD.tenant_id,OLD.app_slug,OLD.delivery_id,OLD.event,OLD.action,OLD.payload,OLD.signature_valid,OLD.installation_id,OLD.github_app_id,OLD.raw_body,OLD.raw_sha256,OLD.retained_headers,OLD.key_generation,OLD.received_at)
  THEN RAISE EXCEPTION 'retained webhook acceptance is immutable'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER preserve_webhook_acceptance BEFORE UPDATE OR DELETE ON webhook_deliveries FOR EACH ROW EXECUTE FUNCTION preserve_webhook_acceptance();
CREATE FUNCTION preserve_webhook_outbox_identity() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'durable outbox cannot be deleted'; END IF;
  IF ROW(NEW.id,NEW.tenant_id,NEW.delivery_id,NEW.installation_id,NEW.app_namespace,NEW.created_at)
    IS DISTINCT FROM ROW(OLD.id,OLD.tenant_id,OLD.delivery_id,OLD.installation_id,OLD.app_namespace,OLD.created_at)
    OR (OLD.state='queued' AND NEW IS DISTINCT FROM OLD)
  THEN RAISE EXCEPTION 'durable outbox identity is immutable'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER preserve_webhook_outbox_identity BEFORE UPDATE OR DELETE ON webhook_outbox FOR EACH ROW EXECUTE FUNCTION preserve_webhook_outbox_identity();

-- External repository identity and archival state are source authority too.
-- Protect all rows so concurrent binding provisioning cannot race a tenant retarget.
CREATE FUNCTION repository_external_identity_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF ROW(NEW.id,NEW.tenant_id,NEW.organization_id,NEW.installation_id,NEW.github_repo_id,NEW.full_name,NEW.archived)
    IS DISTINCT FROM ROW(OLD.id,OLD.tenant_id,OLD.organization_id,OLD.installation_id,OLD.github_repo_id,OLD.full_name,OLD.archived)
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles r JOIN pg_catalog.pg_class c ON c.oid=TG_RELID WHERE r.rolname=current_user AND (r.rolsuper OR r.oid=c.relowner))
  THEN RAISE EXCEPTION 'repository source identity requires operator provisioning' USING ERRCODE='42501'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER repository_external_identity_guard BEFORE UPDATE ON repositories FOR EACH ROW EXECUTE FUNCTION repository_external_identity_guard();

-- Restore every existing FORCE boundary before the atomic migration commits.
ALTER TABLE installations FORCE ROW LEVEL SECURITY;
ALTER TABLE repositories FORCE ROW LEVEL SECURITY;
ALTER TABLE webhook_deliveries FORCE ROW LEVEL SECURITY;
ALTER TABLE delivery_reconciliations FORCE ROW LEVEL SECURITY;
