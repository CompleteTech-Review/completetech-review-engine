-- The inverse cannot silently discard configured organization caps.
-- Run as migration owner in one transaction so refusal restores FORCE.
LOCK TABLE usage_reservations, usage_ledger_accounts IN ACCESS EXCLUSIVE MODE;
ALTER TABLE usage_ledger_accounts NO FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM usage_ledger_accounts
    WHERE daily_cost_cap_micros IS NOT NULL OR monthly_cost_cap_micros IS NOT NULL
      OR run_max_cost_micros IS NOT NULL) THEN
    RAISE EXCEPTION 'cannot discard configured spend caps' USING ERRCODE = '23514';
  END IF;
END $$;
ALTER TABLE usage_ledger_accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE usage_reservations NO FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM usage_reservations) THEN
    RAISE EXCEPTION 'cannot discard reservation cap windows' USING ERRCODE = '23514';
  END IF;
END $$;
ALTER TABLE usage_reservations FORCE ROW LEVEL SECURITY;
DROP TRIGGER usage_reservations_admission_time ON usage_reservations;
DROP FUNCTION guard_reservation_admission_time();
-- Reverse 0049: drop the runtime headroom reader, restore the 0010 admission
-- trigger function and drop the cap columns. Retained reservations refuse rollback.
DROP FUNCTION spend_headroom(uuid, uuid);

-- The applied 0010 function body contains CRLF line endings. Reconstruct those
-- bytes explicitly so the inverse restores its exact catalog without changing
-- the historical migration or weakening catalog comparison.
DO $ctr_restore_0010$
BEGIN
  EXECUTE pg_catalog.replace($ctr_0010_ddl$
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
$ctr_0010_ddl$, E'\n', E'\r\n');
END;
$ctr_restore_0010$;

DROP INDEX usage_reservations_review_run_idx;
DROP INDEX usage_reservations_cap_window_idx;

ALTER TABLE usage_ledger_accounts
  DROP COLUMN daily_cost_cap_micros,
  DROP COLUMN monthly_cost_cap_micros,
  DROP COLUMN run_max_cost_micros;

ALTER TABLE usage_reservations DROP COLUMN cap_window_at;
