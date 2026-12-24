-- Persist the missing quote and credit-entry entities without rewriting existing
-- usage or account balances. A posting service must reconcile entries separately.
CREATE TABLE review_unit_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  review_run_id uuid,
  idempotency_key text NOT NULL CHECK (idempotency_key ~ '[^[:space:]]' AND octet_length(idempotency_key) <= 512),
  quoted_units numeric(18, 4) NOT NULL CHECK (quoted_units >= 0 AND quoted_units <> 'NaN'::numeric),
  quoted_cost_micros bigint NOT NULL CHECK (quoted_cost_micros >= 0),
  formula_version text NOT NULL CHECK (formula_version ~ '[^[:space:]]'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (account_id, tenant_id)
    REFERENCES usage_ledger_accounts (id, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (review_run_id, tenant_id)
    REFERENCES review_runs (id, tenant_id) ON DELETE RESTRICT
);

-- Bind a credit entry to the same account as its optional reservation.
CREATE UNIQUE INDEX usage_reservations_id_tenant_account_key
  ON usage_reservations (id, tenant_id, account_id);

CREATE TABLE credit_ledger_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  reservation_id uuid,
  idempotency_key text NOT NULL CHECK (idempotency_key ~ '[^[:space:]]' AND octet_length(idempotency_key) <= 512),
  units_delta numeric(18, 4) NOT NULL CHECK (units_delta <> 0 AND units_delta <> 'NaN'::numeric),
  reason text NOT NULL CHECK (reason ~ '[^[:space:]]'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (account_id, tenant_id)
    REFERENCES usage_ledger_accounts (id, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (reservation_id, tenant_id, account_id)
    REFERENCES usage_reservations (id, tenant_id, account_id) ON DELETE RESTRICT
);

CREATE FUNCTION prevent_billing_history_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = '23514';
END;
$$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['review_unit_quotes', 'credit_ledger_entries'] LOOP
    EXECUTE format('CREATE TRIGGER billing_history_append_only BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION prevent_billing_history_mutation()', t);
    EXECUTE format('CREATE TRIGGER billing_history_no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION prevent_billing_history_mutation()', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY ctr_tenant_access ON %I AS PERMISSIVE FOR ALL TO PUBLIC USING (tenant_id = %I.tenant_context_id()) WITH CHECK (tenant_id = %I.tenant_context_id())', t, current_schema(), current_schema());
    EXECUTE format('CREATE POLICY ctr_tenant_guard ON %I AS RESTRICTIVE FOR ALL TO PUBLIC USING (tenant_id = %I.tenant_context_id()) WITH CHECK (tenant_id = %I.tenant_context_id())', t, current_schema(), current_schema());
  END LOOP;
END $$;
