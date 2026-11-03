-- 0019: persisted idempotency keys for the remaining state-changing write paths.
-- Columns are nullable for existing rows; every new write supplies a key, and the
-- partial unique index makes a retry collide per tenant.

ALTER TABLE delivery_reconciliations
  ADD COLUMN idempotency_key text
    CHECK (idempotency_key IS NULL OR length(idempotency_key) > 0);
CREATE UNIQUE INDEX delivery_reconciliations_tenant_key_idx
  ON delivery_reconciliations (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE review_runs
  ADD COLUMN idempotency_key text
    CHECK (idempotency_key IS NULL OR length(idempotency_key) > 0);
CREATE UNIQUE INDEX review_runs_tenant_key_idx
  ON review_runs (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE review_run_agents
  ADD COLUMN idempotency_key text
    CHECK (idempotency_key IS NULL OR length(idempotency_key) > 0);
CREATE UNIQUE INDEX review_run_agents_tenant_key_idx
  ON review_run_agents (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE billing_channels
  ADD COLUMN idempotency_key text
    CHECK (idempotency_key IS NULL OR length(idempotency_key) > 0);
CREATE UNIQUE INDEX billing_channels_tenant_key_idx
  ON billing_channels (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE subscriptions
  ADD COLUMN idempotency_key text
    CHECK (idempotency_key IS NULL OR length(idempotency_key) > 0);
CREATE UNIQUE INDEX subscriptions_tenant_key_idx
  ON subscriptions (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE suppressions
  ADD COLUMN idempotency_key text
    CHECK (idempotency_key IS NULL OR length(idempotency_key) > 0);
CREATE UNIQUE INDEX suppressions_tenant_key_idx
  ON suppressions (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE overrides
  ADD COLUMN idempotency_key text
    CHECK (idempotency_key IS NULL OR length(idempotency_key) > 0);
CREATE UNIQUE INDEX overrides_tenant_key_idx
  ON overrides (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
