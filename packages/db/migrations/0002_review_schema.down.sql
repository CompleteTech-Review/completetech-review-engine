DROP TABLE review_runs;
DROP TABLE commit_snapshots;
DROP TABLE pull_requests;
DROP TABLE delivery_reconciliations;
DROP TABLE webhook_deliveries;
ALTER TABLE repositories DROP CONSTRAINT repositories_id_tenant_id_key;
