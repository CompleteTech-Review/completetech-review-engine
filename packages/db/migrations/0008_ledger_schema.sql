-- 0008: review-unit and monetary ledger with admission reservations, invocation
-- usage events and settlement. Reservations hold units without moving the balance;
-- settlement deducts only actual usage and records the released remainder.
--
-- Integrity model:
-- - usage_reservations identity and financial terms (id, tenant, account, review
--   run, idempotency key, requested and reserved amounts) are frozen at
--   admission; the only permitted update is the closure reserved -> settled |
--   released | expired, which must set closed_at. Every other transition,
--   including same-state rewrites and reopening a closed reservation, is
--   rejected, so a reservation can never be settled twice.
-- - usage_events and usage_settlements are append-only: UPDATE, DELETE and
--   TRUNCATE are rejected, mirroring audit_events in 0007.
-- - Over-reservation recovery: admission and the open-reservation check cap
--   usage_events at the reservation, so over-usage can only appear through data
--   that bypassed those checks (a disabled trigger, a bug, or manual drift).
--   Settlement is the recovery path: it caps the settled amount at the reserved
--   units/cost and records the excess in overage_units / overage_cost_micros
--   instead of failing; the account balance is only ever reduced by the capped
--   amount, so a settlement can never wedge the reservation open forever.
-- - Settlements must state their currency explicitly and it must match the
--   ledger account's currency.
CREATE TABLE usage_ledger_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL UNIQUE REFERENCES tenants (id) ON DELETE CASCADE,
  billing_account_id uuid,
  review_unit_balance numeric(18, 4) NOT NULL DEFAULT 0 CHECK (review_unit_balance >= 0),
  monetary_balance_micros bigint NOT NULL DEFAULT 0 CHECK (monetary_balance_micros >= 0),
  currency char(3) NOT NULL DEFAULT 'USD' CHECK (currency ~ '^[A-Z]{3}$'),
  safety_reserve_units numeric(18, 4) NOT NULL DEFAULT 1 CHECK (safety_reserve_units >= 0),
  safety_reserve_micros bigint NOT NULL DEFAULT 0 CHECK (safety_reserve_micros >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (billing_account_id, tenant_id)
    REFERENCES billing_accounts (id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE usage_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  account_id uuid NOT NULL,
  review_run_id uuid,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) > 0),
  requested_units numeric(18, 4) NOT NULL CHECK (requested_units > 0),
  requested_cost_micros bigint NOT NULL CHECK (requested_cost_micros >= 0),
  reserved_units numeric(18, 4) NOT NULL DEFAULT 0 CHECK (reserved_units >= 0),
  reserved_cost_micros bigint NOT NULL DEFAULT 0 CHECK (reserved_cost_micros >= 0),
  status text NOT NULL DEFAULT 'reserved'
    CHECK (status IN ('reserved', 'settled', 'released', 'expired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (account_id, tenant_id)
    REFERENCES usage_ledger_accounts (id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (review_run_id, tenant_id)
    REFERENCES review_runs (id, tenant_id) ON DELETE CASCADE
);

-- A reservation is immutable except for its single closure. Identity, tenant,
-- account, review run, idempotency key and every amount are frozen; the only
-- permitted update is reserved -> settled | released | expired with closed_at
-- set, so a settled reservation can never be reopened and settled again.
CREATE OR REPLACE FUNCTION enforce_usage_reservation_transition()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.account_id IS DISTINCT FROM OLD.account_id
     OR NEW.review_run_id IS DISTINCT FROM OLD.review_run_id
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.requested_units IS DISTINCT FROM OLD.requested_units
     OR NEW.requested_cost_micros IS DISTINCT FROM OLD.requested_cost_micros
     OR NEW.reserved_units IS DISTINCT FROM OLD.reserved_units
     OR NEW.reserved_cost_micros IS DISTINCT FROM OLD.reserved_cost_micros THEN
    RAISE EXCEPTION 'usage reservation % identity and terms are frozen', OLD.id;
  END IF;

  IF OLD.status <> 'reserved'
     OR NEW.status NOT IN ('settled', 'released', 'expired') THEN
    RAISE EXCEPTION
      'illegal usage reservation status transition % -> %', OLD.status, NEW.status;
  END IF;

  IF NEW.closed_at IS NULL THEN
    RAISE EXCEPTION 'usage reservation % cannot close without closed_at', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER usage_reservations_transition_guard
  BEFORE UPDATE ON usage_reservations
  FOR EACH ROW
  EXECUTE FUNCTION enforce_usage_reservation_transition();

CREATE TABLE usage_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  reservation_id uuid NOT NULL,
  review_run_id uuid,
  kind text NOT NULL CHECK (kind IN ('model', 'tool', 'review')),
  units numeric(18, 4) NOT NULL CHECK (units >= 0),
  cost_micros bigint NOT NULL CHECK (cost_micros >= 0),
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

-- Invocation usage events are the ledger's source of truth: append-only, with
-- no update, delete or truncate path, mirroring audit_events in 0007.
CREATE OR REPLACE FUNCTION prevent_usage_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'usage_events are append-only';
  RETURN NULL;
END;
$$;

CREATE TRIGGER usage_events_append_only
  BEFORE UPDATE OR DELETE ON usage_events
  FOR EACH ROW
  EXECUTE FUNCTION prevent_usage_event_mutation();

CREATE TRIGGER usage_events_prevent_truncate
  BEFORE TRUNCATE ON usage_events
  FOR EACH STATEMENT
  EXECUTE FUNCTION prevent_usage_event_mutation();

CREATE TABLE usage_settlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  reservation_id uuid NOT NULL,
  settled_units numeric(18, 4) NOT NULL DEFAULT 0 CHECK (settled_units >= 0),
  settled_cost_micros bigint NOT NULL DEFAULT 0 CHECK (settled_cost_micros >= 0),
  released_units numeric(18, 4) NOT NULL DEFAULT 0 CHECK (released_units >= 0),
  released_cost_micros bigint NOT NULL DEFAULT 0 CHECK (released_cost_micros >= 0),
  overage_units numeric(18, 4) NOT NULL DEFAULT 0 CHECK (overage_units >= 0),
  overage_cost_micros bigint NOT NULL DEFAULT 0 CHECK (overage_cost_micros >= 0),
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  settled_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (reservation_id),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (reservation_id, tenant_id)
    REFERENCES usage_reservations (id, tenant_id) ON DELETE RESTRICT
);

-- Settlements are money-movement records: append-only, with no update, delete
-- or truncate path, mirroring audit_events in 0007.
CREATE OR REPLACE FUNCTION prevent_usage_settlement_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'usage_settlements are append-only';
  RETURN NULL;
END;
$$;

CREATE TRIGGER usage_settlements_append_only
  BEFORE UPDATE OR DELETE ON usage_settlements
  FOR EACH ROW
  EXECUTE FUNCTION prevent_usage_settlement_mutation();

CREATE TRIGGER usage_settlements_prevent_truncate
  BEFORE TRUNCATE ON usage_settlements
  FOR EACH STATEMENT
  EXECUTE FUNCTION prevent_usage_settlement_mutation();

CREATE OR REPLACE FUNCTION reserve_ledger_usage()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  balance_units numeric;
  balance_cost bigint;
  safety_units numeric;
  safety_cost bigint;
  open_units numeric;
  open_cost bigint;
  existing uuid;
BEGIN
  -- A repeated (tenant, idempotency_key) pair is a retry of an existing
  -- reservation, never a fresh admission: report it as a duplicate before any
  -- budget check so a retry is not misread as an over-budget rejection.
  EXECUTE format(
    'SELECT id FROM %I.usage_reservations WHERE tenant_id = $1 AND idempotency_key = $2',
    TG_TABLE_SCHEMA
  ) INTO existing USING NEW.tenant_id, NEW.idempotency_key;
  IF existing IS NOT NULL THEN
    RAISE EXCEPTION 'duplicate reservation for idempotency key %', NEW.idempotency_key
      USING ERRCODE = '23505';
  END IF;

  EXECUTE format(
    'SELECT review_unit_balance, monetary_balance_micros, safety_reserve_units, safety_reserve_micros
       FROM %I.usage_ledger_accounts
      WHERE id = $1 AND tenant_id = $2
      FOR UPDATE',
    TG_TABLE_SCHEMA
  ) INTO balance_units, balance_cost, safety_units, safety_cost
    USING NEW.account_id, NEW.tenant_id;
  IF balance_units IS NULL THEN
    RAISE EXCEPTION 'ledger account % does not belong to tenant %', NEW.account_id, NEW.tenant_id
      USING ERRCODE = '23503';
  END IF;

  EXECUTE format(
    'SELECT COALESCE(SUM(reserved_units), 0), COALESCE(SUM(reserved_cost_micros), 0)
       FROM %I.usage_reservations
      WHERE account_id = $1 AND status = ''reserved''',
    TG_TABLE_SCHEMA
  ) INTO open_units, open_cost USING NEW.account_id;

  IF balance_units - open_units - safety_units < NEW.requested_units THEN
    RAISE EXCEPTION 'insufficient review units: balance % open % safety % requested %',
      balance_units, open_units, safety_units, NEW.requested_units;
  END IF;
  IF balance_cost - open_cost - safety_cost < NEW.requested_cost_micros THEN
    RAISE EXCEPTION 'insufficient monetary budget: balance % open % safety % requested %',
      balance_cost, open_cost, safety_cost, NEW.requested_cost_micros;
  END IF;

  NEW.reserved_units := NEW.requested_units;
  NEW.reserved_cost_micros := NEW.requested_cost_micros;
  RETURN NEW;
END;
$$;

CREATE TRIGGER usage_reservations_admission
  BEFORE INSERT ON usage_reservations
  FOR EACH ROW
  EXECUTE FUNCTION reserve_ledger_usage();

CREATE OR REPLACE FUNCTION reserve_ledger_usage_open()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  status text;
  reserved_units numeric;
  reserved_cost bigint;
  used_units numeric;
  used_cost bigint;
BEGIN
  EXECUTE format(
    'SELECT status, reserved_units, reserved_cost_micros
       FROM %I.usage_reservations
      WHERE id = $1 AND tenant_id = $2
      FOR UPDATE',
    TG_TABLE_SCHEMA
  ) INTO status, reserved_units, reserved_cost
    USING NEW.reservation_id, NEW.tenant_id;
  IF status IS NULL THEN
    RAISE EXCEPTION 'usage event reservation % does not exist for tenant %',
      NEW.reservation_id, NEW.tenant_id
      USING ERRCODE = '23503';
  END IF;
  IF status IS DISTINCT FROM 'reserved' THEN
    RAISE EXCEPTION 'usage event reservation % is not open', NEW.reservation_id;
  END IF;

  EXECUTE format(
    'SELECT COALESCE(SUM(units), 0), COALESCE(SUM(cost_micros), 0)
       FROM %I.usage_events
      WHERE reservation_id = $1 AND tenant_id = $2',
    TG_TABLE_SCHEMA
  ) INTO used_units, used_cost USING NEW.reservation_id, NEW.tenant_id;

  IF used_units + NEW.units > reserved_units OR used_cost + NEW.cost_micros > reserved_cost THEN
    RAISE EXCEPTION 'usage event exceeds reservation %', NEW.reservation_id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER usage_events_require_open_reservation
  BEFORE INSERT ON usage_events
  FOR EACH ROW
  EXECUTE FUNCTION reserve_ledger_usage_open();

CREATE OR REPLACE FUNCTION settle_ledger_usage()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  status text;
  reserved_units numeric;
  reserved_cost bigint;
  used_units numeric;
  used_cost bigint;
  account uuid;
  account_currency char(3);
BEGIN
  EXECUTE format(
    'SELECT status, reserved_units, reserved_cost_micros, account_id
       FROM %I.usage_reservations
      WHERE id = $1 AND tenant_id = $2
      FOR UPDATE',
    TG_TABLE_SCHEMA
  ) INTO status, reserved_units, reserved_cost, account
    USING NEW.reservation_id, NEW.tenant_id;
  IF status IS NULL THEN
    RAISE EXCEPTION 'reservation % does not exist for tenant %',
      NEW.reservation_id, NEW.tenant_id
      USING ERRCODE = '23503';
  END IF;
  IF status IS DISTINCT FROM 'reserved' THEN
    RAISE EXCEPTION 'reservation % is not open for settlement', NEW.reservation_id;
  END IF;

  IF NEW.currency IS NULL THEN
    RAISE EXCEPTION 'settlement currency is required for reservation %', NEW.reservation_id;
  END IF;
  EXECUTE format(
    'SELECT currency FROM %I.usage_ledger_accounts WHERE id = $1 AND tenant_id = $2',
    TG_TABLE_SCHEMA
  ) INTO account_currency USING account, NEW.tenant_id;
  IF NEW.currency IS DISTINCT FROM account_currency THEN
    RAISE EXCEPTION 'settlement currency % does not match ledger account currency %',
      NEW.currency, account_currency;
  END IF;

  EXECUTE format(
    'SELECT COALESCE(SUM(units), 0), COALESCE(SUM(cost_micros), 0)
       FROM %I.usage_events
      WHERE reservation_id = $1 AND tenant_id = $2',
    TG_TABLE_SCHEMA
  ) INTO used_units, used_cost USING NEW.reservation_id, NEW.tenant_id;

  -- Over-reservation recovery: actual usage above the reservation settles at
  -- the reserved cap and the excess is recorded as overage instead of failing
  -- the settlement, so the reservation always reaches a terminal state. The
  -- account balance is only ever reduced by the capped amount.
  NEW.settled_units := LEAST(used_units, reserved_units);
  NEW.settled_cost_micros := LEAST(used_cost, reserved_cost);
  NEW.overage_units := GREATEST(used_units - reserved_units, 0);
  NEW.overage_cost_micros := GREATEST(used_cost - reserved_cost, 0);
  NEW.released_units := GREATEST(reserved_units - used_units, 0);
  NEW.released_cost_micros := GREATEST(reserved_cost - used_cost, 0);

  EXECUTE format(
    'UPDATE %I.usage_ledger_accounts
        SET review_unit_balance = review_unit_balance - $1,
            monetary_balance_micros = monetary_balance_micros - $2,
            updated_at = now()
      WHERE id = $3 AND tenant_id = $4',
    TG_TABLE_SCHEMA
  ) USING NEW.settled_units, NEW.settled_cost_micros, account, NEW.tenant_id;

  EXECUTE format(
    'UPDATE %I.usage_reservations
        SET status = ''settled'', closed_at = now()
      WHERE id = $1 AND tenant_id = $2',
    TG_TABLE_SCHEMA
  ) USING NEW.reservation_id, NEW.tenant_id;

  RETURN NEW;
END;
$$;

CREATE TRIGGER usage_settlements_settle
  BEFORE INSERT ON usage_settlements
  FOR EACH ROW
  EXECUTE FUNCTION settle_ledger_usage();

-- Idempotent admission: a repeated key returns the original reservation, even under
-- concurrent callers. The advisory lock serializes the same tenant/key pair.
CREATE OR REPLACE FUNCTION reserve_usage(
  p_tenant_id uuid,
  p_account_id uuid,
  p_review_run_id uuid,
  p_idempotency_key text,
  p_units numeric,
  p_cost_micros bigint
)
RETURNS uuid
LANGUAGE plpgsql
SET search_path FROM CURRENT
AS $$
DECLARE
  existing uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtext(p_tenant_id::text || ':' || p_idempotency_key)::bigint
  );
  SELECT id INTO existing
    FROM usage_reservations
   WHERE tenant_id = p_tenant_id AND idempotency_key = p_idempotency_key;
  IF existing IS NOT NULL THEN
    RETURN existing;
  END IF;

  INSERT INTO usage_reservations
    (tenant_id, account_id, review_run_id, idempotency_key, requested_units, requested_cost_micros)
  VALUES
    (p_tenant_id, p_account_id, p_review_run_id, p_idempotency_key, p_units, p_cost_micros)
  RETURNING id INTO existing;
  RETURN existing;
END;
$$;

CREATE INDEX usage_reservations_account_status_idx
  ON usage_reservations (account_id, status);
CREATE INDEX usage_reservations_tenant_status_idx
  ON usage_reservations (tenant_id, status, created_at);
CREATE INDEX usage_events_tenant_reservation_idx
  ON usage_events (tenant_id, reservation_id, occurred_at);
CREATE INDEX usage_settlements_tenant_time_idx
  ON usage_settlements (tenant_id, settled_at);
