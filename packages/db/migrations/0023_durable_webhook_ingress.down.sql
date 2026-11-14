-- Migration-owner inspection is protected by exclusive DDL locks and one transaction.
-- Any refusal rolls back these temporary owner-only FORCE changes atomically.
ALTER TABLE installations NO FORCE ROW LEVEL SECURITY;
ALTER TABLE repositories NO FORCE ROW LEVEL SECURITY;
ALTER TABLE webhook_deliveries NO FORCE ROW LEVEL SECURITY;
ALTER TABLE delivery_reconciliations NO FORCE ROW LEVEL SECURITY;
ALTER TABLE webhook_outbox NO FORCE ROW LEVEL SECURITY;
ALTER TABLE repository_installation_bindings NO FORCE ROW LEVEL SECURITY;
-- Never silently destroy retained delivery bytes or pending/confirmed work.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM webhook_outbox) OR EXISTS (SELECT 1 FROM webhook_deliveries WHERE raw_body IS NOT NULL)
    OR EXISTS (SELECT 1 FROM repository_installation_bindings) OR EXISTS (SELECT 1 FROM installations WHERE app_namespace IS NOT NULL) THEN
    RAISE EXCEPTION 'durable ingress requires reviewed drain/export before downgrade';
  END IF;
  IF EXISTS (SELECT 1 FROM webhook_deliveries GROUP BY delivery_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'downgrade requires globally unique delivery IDs across apps';
  END IF;
  IF EXISTS (SELECT 1 FROM delivery_reconciliations r WHERE (r.reconciliation_creation_status IS NOT NULL AND r.reconciliation_creation_status <> r.status)
    OR (r.reconciliation_keyless AND r.idempotency_key <> 'db:reconciliation:' || r.tenant_id::text || ':' || r.delivery_id || ':' || r.reconciliation_creation_status)
    OR NOT EXISTS (
    SELECT 1 FROM delivery_reconciliations old WHERE old.tenant_id=r.tenant_id
      AND old.app_slug=r.app_slug AND old.delivery_id=r.delivery_id AND old.status=r.status
      AND old.idempotency_key='db:reconciliation:' || r.tenant_id::text || ':' || r.delivery_id || ':' || r.status
  )) THEN
    RAISE EXCEPTION 'downgrade requires reconciliation of keyless retry identities';
  END IF;
END $$;
DROP TRIGGER preserve_webhook_acceptance ON webhook_deliveries;
DROP FUNCTION preserve_webhook_acceptance();
DROP TRIGGER preserve_webhook_outbox_identity ON webhook_outbox;
DROP FUNCTION preserve_webhook_outbox_identity();
DROP TRIGGER delivery_reconciliations_identity_immutable ON delivery_reconciliations;
DROP FUNCTION preserve_reconciliation_identity();
DROP INDEX delivery_reconciliations_keyless_identity_idx;
ALTER TABLE delivery_reconciliations DROP COLUMN reconciliation_creation_status, DROP COLUMN reconciliation_keyless;
DROP TRIGGER delivery_reconciliations_assign_key ON delivery_reconciliations;
DROP FUNCTION assign_app_reconciliation_key();
CREATE TRIGGER delivery_reconciliations_assign_key BEFORE INSERT ON delivery_reconciliations FOR EACH ROW EXECUTE FUNCTION assign_idempotency_key();
DROP TABLE webhook_dispatch_routes;
DROP TRIGGER webhook_dispatch_route_sync ON webhook_outbox;
DROP FUNCTION webhook_dispatch_route_sync();
DROP TABLE webhook_outbox;
DROP TRIGGER webhook_installation_route_sync ON installations;
DROP FUNCTION webhook_installation_route_sync();
DROP TABLE webhook_installation_routes;
DROP TRIGGER webhook_installation_identity_guard ON installations;
DROP FUNCTION webhook_installation_identity_guard();
ALTER TABLE webhook_deliveries DROP CONSTRAINT webhook_deliveries_outbox_binding;
ALTER TABLE webhook_deliveries DROP CONSTRAINT webhook_deliveries_installation_fk;
ALTER TABLE webhook_deliveries DROP CONSTRAINT webhook_deliveries_raw_contract;
ALTER TABLE webhook_deliveries DROP COLUMN raw_body, DROP COLUMN raw_sha256, DROP COLUMN retained_headers, DROP COLUMN key_generation, DROP COLUMN installation_id, DROP COLUMN github_app_id;
ALTER TABLE delivery_reconciliations DROP CONSTRAINT delivery_reconciliations_app_delivery_fk;
ALTER TABLE webhook_deliveries DROP CONSTRAINT webhook_deliveries_tenant_app_delivery_key;
ALTER TABLE webhook_deliveries DROP CONSTRAINT webhook_deliveries_app_delivery_key;
DROP INDEX webhook_deliveries_app_guid_key;
ALTER TABLE webhook_deliveries DROP COLUMN delivery_guid;
ALTER TABLE webhook_deliveries ADD UNIQUE (delivery_id), ADD UNIQUE (tenant_id, delivery_id);
ALTER TABLE delivery_reconciliations DROP COLUMN app_slug;
ALTER TABLE delivery_reconciliations ADD FOREIGN KEY (tenant_id, delivery_id) REFERENCES webhook_deliveries(tenant_id, delivery_id) ON DELETE CASCADE;
DROP TRIGGER repository_external_identity_guard ON repositories;
DROP FUNCTION repository_external_identity_guard();
DROP TABLE repository_installation_bindings;
DROP FUNCTION repository_installation_operator_guard();
ALTER TABLE repositories DROP CONSTRAINT repositories_org_binding_key;
ALTER TABLE installations DROP CONSTRAINT installations_identity_key;
ALTER TABLE installations DROP CONSTRAINT installations_tenant_app_github_key;
DROP INDEX installations_legacy_github_key;
ALTER TABLE installations ADD CONSTRAINT installations_tenant_id_github_installation_id_key UNIQUE (tenant_id,github_installation_id);
ALTER TABLE installations DROP CONSTRAINT installations_app_identity_pair;
ALTER TABLE installations DROP COLUMN app_namespace, DROP COLUMN github_app_id;

ALTER TABLE installations FORCE ROW LEVEL SECURITY;
ALTER TABLE repositories FORCE ROW LEVEL SECURITY;
ALTER TABLE webhook_deliveries FORCE ROW LEVEL SECURITY;
ALTER TABLE delivery_reconciliations FORCE ROW LEVEL SECURITY;
