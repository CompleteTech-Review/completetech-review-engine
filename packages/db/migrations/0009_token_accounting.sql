-- 0009: per-invocation token, cache and cost accounting. Each invocation emits one
-- ledger usage event under its reservation, so the ledger settles from the same
-- accounting record the gateway wrote.
CREATE TABLE model_invocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  reservation_id uuid NOT NULL,
  review_run_id uuid,
  agent_manifest_id uuid REFERENCES agent_manifests (id) ON DELETE RESTRICT,
  provider text NOT NULL CHECK (length(provider) > 0),
  model text NOT NULL CHECK (length(model) > 0),
  request_id text,
  input_tokens integer NOT NULL CHECK (input_tokens >= 0),
  output_tokens integer NOT NULL CHECK (output_tokens >= 0),
  cache_read_tokens integer NOT NULL DEFAULT 0 CHECK (cache_read_tokens >= 0),
  cache_write_tokens integer NOT NULL DEFAULT 0 CHECK (cache_write_tokens >= 0),
  cost_micros bigint NOT NULL CHECK (cost_micros >= 0),
  currency char(3) NOT NULL DEFAULT 'USD' CHECK (currency ~ '^[A-Z]{3}$'),
  billable_units numeric(18, 4) NOT NULL DEFAULT 0 CHECK (billable_units >= 0),
  status text NOT NULL CHECK (status IN ('completed', 'failed')),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) > 0),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (reservation_id, tenant_id)
    REFERENCES usage_reservations (id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (review_run_id, tenant_id)
    REFERENCES review_runs (id, tenant_id) ON DELETE CASCADE
);

CREATE OR REPLACE FUNCTION record_model_invocation_usage()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  EXECUTE format(
    'INSERT INTO %I.usage_events
       (tenant_id, reservation_id, review_run_id, kind, units, cost_micros,
        idempotency_key, details)
     VALUES ($1, $2, $3, ''model'', $4, $5, $6, $7)',
    TG_TABLE_SCHEMA
  ) USING
    NEW.tenant_id,
    NEW.reservation_id,
    NEW.review_run_id,
    NEW.billable_units,
    NEW.cost_micros,
    'model-invocation:' || NEW.id,
    jsonb_build_object(
      'invocation_id', NEW.id,
      'provider', NEW.provider,
      'model', NEW.model,
      'input_tokens', NEW.input_tokens,
      'output_tokens', NEW.output_tokens,
      'cache_read_tokens', NEW.cache_read_tokens,
      'cache_write_tokens', NEW.cache_write_tokens
    );
  RETURN NEW;
END;
$$;

CREATE TRIGGER model_invocations_feed_ledger
  AFTER INSERT ON model_invocations
  FOR EACH ROW
  EXECUTE FUNCTION record_model_invocation_usage();

CREATE INDEX model_invocations_tenant_reservation_idx
  ON model_invocations (tenant_id, reservation_id, occurred_at);
CREATE INDEX model_invocations_tenant_provider_model_idx
  ON model_invocations (tenant_id, provider, model, occurred_at);
