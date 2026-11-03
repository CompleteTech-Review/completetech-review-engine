-- 0006: idempotent payment-provider events and reconciliation outcomes.
-- A provider event is accepted once per provider and provider_event_id; a replay is a
-- no-op at the database boundary. Reconciliation records are idempotent per provider
-- key so a retried reconciliation cannot duplicate an outcome.
CREATE TABLE payment_provider_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES tenants (id) ON DELETE CASCADE,
  billing_account_id uuid,
  provider text NOT NULL
    CHECK (provider IN ('stripe', 'github_marketplace', 'invoice')),
  provider_event_id text NOT NULL CHECK (length(provider_event_id) > 0),
  event_type text NOT NULL CHECK (length(event_type) > 0),
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'received'
    CHECK (status IN ('received', 'processing', 'processed', 'ignored', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  UNIQUE (provider, provider_event_id),
  UNIQUE (id, tenant_id),
  CHECK (billing_account_id IS NULL OR tenant_id IS NOT NULL),
  FOREIGN KEY (billing_account_id, tenant_id)
    REFERENCES billing_accounts (id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE reconciliation_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES tenants (id) ON DELETE CASCADE,
  billing_account_id uuid,
  provider text NOT NULL
    CHECK (provider IN ('stripe', 'github_marketplace', 'invoice')),
  reconciliation_key text NOT NULL CHECK (length(reconciliation_key) > 0),
  object_type text NOT NULL
    CHECK (object_type IN ('account', 'subscription', 'invoice', 'payment', 'entitlement')),
  object_id text NOT NULL CHECK (length(object_id) > 0),
  outcome text NOT NULL
    CHECK (outcome IN ('matched', 'mismatched', 'missing', 'duplicate', 'repaired')),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  reconciled_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, reconciliation_key),
  UNIQUE (id, tenant_id),
  CHECK (billing_account_id IS NULL OR tenant_id IS NOT NULL),
  FOREIGN KEY (billing_account_id, tenant_id)
    REFERENCES billing_accounts (id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX payment_provider_events_tenant_status_idx
  ON payment_provider_events (tenant_id, status, received_at);
CREATE INDEX payment_provider_events_provider_type_idx
  ON payment_provider_events (provider, event_type, received_at);
CREATE INDEX reconciliation_records_tenant_outcome_idx
  ON reconciliation_records (tenant_id, outcome, reconciled_at);
CREATE INDEX reconciliation_records_tenant_object_idx
  ON reconciliation_records (tenant_id, provider, object_type, object_id);
