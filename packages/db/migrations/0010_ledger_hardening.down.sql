DROP TRIGGER usage_reservations_transition_guard ON usage_reservations;
DROP TRIGGER usage_events_append_only ON usage_events;
DROP TRIGGER usage_events_prevent_truncate ON usage_events;
DROP TRIGGER usage_settlements_append_only ON usage_settlements;
DROP TRIGGER usage_settlements_prevent_truncate ON usage_settlements;
DROP FUNCTION enforce_usage_reservation_transition();
DROP FUNCTION prevent_usage_event_mutation();
DROP FUNCTION prevent_usage_settlement_mutation();
ALTER TABLE usage_settlements DROP COLUMN overage_units, DROP COLUMN overage_cost_micros,
  ALTER COLUMN currency SET DEFAULT 'USD';
ALTER TABLE usage_ledger_accounts ADD CONSTRAINT usage_ledger_accounts_check
  CHECK (billing_account_id IS NULL OR tenant_id IS NOT NULL);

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
BEGIN
  EXECUTE format(
    'SELECT review_unit_balance, monetary_balance_micros, safety_reserve_units, safety_reserve_micros
       FROM %I.usage_ledger_accounts
      WHERE id = $1 AND tenant_id = $2
      FOR UPDATE',
    TG_TABLE_SCHEMA
  ) INTO balance_units, balance_cost, safety_units, safety_cost
    USING NEW.account_id, NEW.tenant_id;
  IF balance_units IS NULL THEN
    RAISE EXCEPTION 'ledger account % does not belong to tenant %', NEW.account_id, NEW.tenant_id;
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
  reserved_units numeric;
  reserved_cost bigint;
  used_units numeric;
  used_cost bigint;
  account uuid;
BEGIN
  EXECUTE format(
    'SELECT reserved_units, reserved_cost_micros, account_id
       FROM %I.usage_reservations
      WHERE id = $1 AND tenant_id = $2 AND status = ''reserved''
      FOR UPDATE',
    TG_TABLE_SCHEMA
  ) INTO reserved_units, reserved_cost, account
    USING NEW.reservation_id, NEW.tenant_id;
  IF reserved_units IS NULL THEN
    RAISE EXCEPTION 'reservation % is not open for settlement', NEW.reservation_id;
  END IF;

  EXECUTE format(
    'SELECT COALESCE(SUM(units), 0), COALESCE(SUM(cost_micros), 0)
       FROM %I.usage_events
      WHERE reservation_id = $1 AND tenant_id = $2',
    TG_TABLE_SCHEMA
  ) INTO used_units, used_cost USING NEW.reservation_id, NEW.tenant_id;

  IF used_units > reserved_units OR used_cost > reserved_cost THEN
    RAISE EXCEPTION 'actual usage exceeds reservation for %', NEW.reservation_id;
  END IF;

  NEW.settled_units := used_units;
  NEW.settled_cost_micros := used_cost;
  NEW.released_units := reserved_units - used_units;
  NEW.released_cost_micros := reserved_cost - used_cost;

  EXECUTE format(
    'UPDATE %I.usage_ledger_accounts
        SET review_unit_balance = review_unit_balance - $1,
            monetary_balance_micros = monetary_balance_micros - $2,
            updated_at = now()
      WHERE id = $3 AND tenant_id = $4',
    TG_TABLE_SCHEMA
  ) USING used_units, used_cost, account, NEW.tenant_id;

  EXECUTE format(
    'UPDATE %I.usage_reservations
        SET status = ''settled'', closed_at = now()
      WHERE id = $1 AND tenant_id = $2',
    TG_TABLE_SCHEMA
  ) USING NEW.reservation_id, NEW.tenant_id;

  RETURN NEW;
END;
$$;
