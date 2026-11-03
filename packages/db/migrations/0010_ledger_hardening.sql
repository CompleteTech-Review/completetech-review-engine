-- 0010: ledger hardening on top of the applied 0008 migration.
-- Adds reservation transition guards, append-only usage/settlement history,
-- overage columns for settle-at-cap, cross-tenant error codes and currency
-- validation. 0008 is never edited.

ALTER TABLE usage_settlements
  ADD COLUMN overage_units numeric(18, 4) NOT NULL DEFAULT 0 CHECK (overage_units >= 0),
  ADD COLUMN overage_cost_micros bigint NOT NULL DEFAULT 0 CHECK (overage_cost_micros >= 0),
  ALTER COLUMN currency DROP DEFAULT;

ALTER TABLE usage_ledger_accounts
  DROP CONSTRAINT IF EXISTS usage_ledger_accounts_check;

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
