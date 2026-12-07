-- 0049: organization spend caps and stop-before-overspend.
-- Each ledger account (one per tenant organization) may carry a UTC calendar-day
-- cap, a UTC calendar-month cap and a maximum cost per review run, all in micros
-- of the account currency. NULL means uncapped, so existing accounts keep their
-- balance-only admission. Admission refuses a reservation that would take any
-- window past its cap; spend_headroom reports what a run may still spend so the
-- runtime can observe remaining headroom; this does not reserve a paid effect.
-- 0008 and 0010 are never edited.

ALTER TABLE usage_ledger_accounts
  ADD COLUMN daily_cost_cap_micros bigint CHECK (daily_cost_cap_micros >= 0),
  ADD COLUMN monthly_cost_cap_micros bigint CHECK (monthly_cost_cap_micros >= 0),
  ADD COLUMN run_max_cost_micros bigint CHECK (run_max_cost_micros >= 0);

-- Separate cap accounting from existing creation/history timestamps. Existing rows
-- receive one migration-transaction anchor; this is not a reconstruction of their
-- historical admission time. New admissions replace caller input after the lock.
-- Materialize the anchor in rows before setting the default. ADD COLUMN with a
-- stable timestamp default stores the migration time in pg_attribute.attmissingval,
-- making otherwise identical catalog captures differ on every application.
ALTER TABLE usage_reservations ADD COLUMN cap_window_at timestamptz;
ALTER TABLE usage_reservations NO FORCE ROW LEVEL SECURITY;
-- The historical transition guard rejects every non-closing UPDATE. Disable
-- only that guard while backfilling under the ALTER TABLE exclusive lock; no
-- reservation identity, terms, status or history timestamp changes.
ALTER TABLE usage_reservations DISABLE TRIGGER usage_reservations_transition_guard;
UPDATE usage_reservations SET cap_window_at = transaction_timestamp();
ALTER TABLE usage_reservations ENABLE TRIGGER usage_reservations_transition_guard;
ALTER TABLE usage_reservations FORCE ROW LEVEL SECURITY;
ALTER TABLE usage_reservations
  ALTER COLUMN cap_window_at SET NOT NULL,
  ALTER COLUMN cap_window_at SET DEFAULT transaction_timestamp();

-- Cap queries read one account's reservations in one window, or one run's
-- reservations, and only the usage events of those reservations.
CREATE INDEX usage_reservations_cap_window_idx
  ON usage_reservations (tenant_id, account_id, cap_window_at);
CREATE INDEX usage_reservations_review_run_idx
  ON usage_reservations (tenant_id, review_run_id) WHERE review_run_id IS NOT NULL;

-- Committed cost of a reservation: an open reservation counts at its full reserved
-- cost (or its actual usage, if larger); a closed one counts at its actual usage,
-- so released headroom returns to the window and overage never disappears. A
-- reservation belongs to the window in which it was admitted. Each reservation's
-- events are summed through usage_events_tenant_reservation_idx; no tenant-wide
-- event aggregate is built. The same expression appears in spend_headroom below.
CREATE OR REPLACE FUNCTION reserve_ledger_usage()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  balance_units numeric;
  balance_cost bigint;
  safety_units numeric;
  safety_cost bigint;
  open_units numeric;
  open_cost bigint;
  daily_cap bigint;
  monthly_cap bigint;
  run_cap bigint;
  committed bigint;
  day_committed bigint;
  month_committed bigint;
  day_start timestamptz;
  day_end timestamptz;
  month_start timestamptz;
  month_end timestamptz;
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

  -- The account row lock serializes every admission for the organization. Under
  -- READ COMMITTED each later statement takes a fresh snapshot, so a waiter sees
  -- the reservations committed by the previous lock holder.
  EXECUTE format(
    'SELECT review_unit_balance, monetary_balance_micros, safety_reserve_units, safety_reserve_micros,
            daily_cost_cap_micros, monthly_cost_cap_micros, run_max_cost_micros
       FROM %I.usage_ledger_accounts
      WHERE id = $1 AND tenant_id = $2
      FOR UPDATE',
    TG_TABLE_SCHEMA
  ) INTO balance_units, balance_cost, safety_units, safety_cost, daily_cap, monthly_cap, run_cap
    USING NEW.account_id, NEW.tenant_id;
  IF balance_units IS NULL THEN
    RAISE EXCEPTION 'ledger account % does not belong to tenant %', NEW.account_id, NEW.tenant_id
      USING ERRCODE = '23503';
  END IF;

  -- REPEATABLE READ and SERIALIZABLE keep the transaction's first snapshot after
  -- the lock wait, so a concurrent admission committed meanwhile would be missed
  -- and both could pass the same remaining cap. Capped admission fails closed.
  IF (run_cap IS NOT NULL OR daily_cap IS NOT NULL OR monthly_cap IS NOT NULL)
     AND current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'spend cap admission requires READ COMMITTED isolation, not %',
      current_setting('transaction_isolation')
      USING ERRCODE = '55000';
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

  -- The server records the actual admission time after acquiring the account lock.
  -- Caller-supplied past/future timestamps cannot move a charge across cap windows.
  NEW.cap_window_at := clock_timestamp();

  IF run_cap IS NOT NULL AND NEW.review_run_id IS NOT NULL THEN
    EXECUTE format(
      'SELECT COALESCE(SUM(CASE WHEN r.status = ''reserved''
                                THEN GREATEST(r.reserved_cost_micros, e.cost)
                                ELSE e.cost END), 0)::bigint
         FROM %1$I.usage_reservations r
         CROSS JOIN LATERAL (
           SELECT COALESCE(SUM(ev.cost_micros), 0) AS cost
             FROM %1$I.usage_events ev
            WHERE ev.tenant_id = r.tenant_id AND ev.reservation_id = r.id) e
        WHERE r.tenant_id = $1 AND r.account_id = $2 AND r.review_run_id = $3',
      TG_TABLE_SCHEMA
    ) INTO committed USING NEW.tenant_id, NEW.account_id, NEW.review_run_id;
  ELSE
    committed := 0;
  END IF;
  IF run_cap IS NOT NULL AND committed + NEW.requested_cost_micros > run_cap THEN
    RAISE EXCEPTION 'spend cap exceeded: run cap % committed % requested %',
      run_cap, committed, NEW.requested_cost_micros
      USING ERRCODE = '53400';
  END IF;

  IF daily_cap IS NOT NULL OR monthly_cap IS NOT NULL THEN
    day_start := date_trunc('day', NEW.cap_window_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
    day_end := (date_trunc('day', NEW.cap_window_at AT TIME ZONE 'UTC') + interval '1 day')
      AT TIME ZONE 'UTC';
    month_start := date_trunc('month', NEW.cap_window_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
    month_end := (date_trunc('month', NEW.cap_window_at AT TIME ZONE 'UTC') + interval '1 month')
      AT TIME ZONE 'UTC';
    -- One range scan covers both windows: the day lies inside its month.
    EXECUTE format(
      'SELECT COALESCE(SUM(c.cost) FILTER (WHERE r.cap_window_at >= $3 AND r.cap_window_at < $4), 0)::bigint,
              COALESCE(SUM(c.cost) FILTER (WHERE r.cap_window_at >= $5 AND r.cap_window_at < $6), 0)::bigint
         FROM %1$I.usage_reservations r
         CROSS JOIN LATERAL (
           SELECT CASE WHEN r.status = ''reserved''
                       THEN GREATEST(r.reserved_cost_micros, COALESCE(SUM(ev.cost_micros), 0))
                       ELSE COALESCE(SUM(ev.cost_micros), 0) END AS cost
             FROM %1$I.usage_events ev
            WHERE ev.tenant_id = r.tenant_id AND ev.reservation_id = r.id) c
        WHERE r.tenant_id = $1 AND r.account_id = $2
          AND r.cap_window_at >= $7 AND r.cap_window_at < $8',
      TG_TABLE_SCHEMA
    ) INTO day_committed, month_committed
      USING NEW.tenant_id, NEW.account_id, day_start, day_end, month_start, month_end,
        CASE WHEN monthly_cap IS NULL THEN day_start ELSE month_start END,
        CASE WHEN monthly_cap IS NULL THEN day_end ELSE month_end END;
    IF daily_cap IS NOT NULL AND day_committed + NEW.requested_cost_micros > daily_cap THEN
      RAISE EXCEPTION 'spend cap exceeded: daily cap % committed % requested %',
        daily_cap, day_committed, NEW.requested_cost_micros
        USING ERRCODE = '53400';
    END IF;
    IF monthly_cap IS NOT NULL AND month_committed + NEW.requested_cost_micros > monthly_cap THEN
      RAISE EXCEPTION 'spend cap exceeded: monthly cap % committed % requested %',
        monthly_cap, month_committed, NEW.requested_cost_micros
        USING ERRCODE = '53400';
    END IF;
  END IF;

  NEW.reserved_units := NEW.requested_units;
  NEW.reserved_cost_micros := NEW.requested_cost_micros;
  RETURN NEW;
END;
$$;

-- Runtime headroom for one reservation, read before each model or tool call. It
-- uses the account's current caps, so lowering a cap is visible to the next
-- reader. A read does not reserve a paid effect or authorize dispatch. A NULL
-- column means that cap is not set. Each figure is the most the run may still
-- spend under that bound; the caller stops when the next call's maximum cost
-- exceeds any of them, but that separate runtime caller is not supplied here.
-- Spend from a reservation admitted in an earlier window counts against that
-- window, not the current one.
CREATE OR REPLACE FUNCTION spend_headroom(p_tenant_id uuid, p_reservation_id uuid)
RETURNS TABLE (
  status text,
  reservation_remaining_micros bigint,
  run_remaining_micros bigint,
  daily_remaining_micros bigint,
  monthly_remaining_micros bigint
)
LANGUAGE plpgsql
SET search_path FROM CURRENT
AS $$
DECLARE
  r record;
  used bigint;
  run_committed bigint := 0;
  day_committed bigint;
  month_committed bigint;
  day_start timestamptz;
  day_end timestamptz;
  month_start timestamptz;
  month_end timestamptz;
BEGIN
  SELECT res.status, res.account_id, res.review_run_id, res.reserved_cost_micros, res.cap_window_at,
         a.daily_cost_cap_micros, a.monthly_cost_cap_micros, a.run_max_cost_micros
    INTO r
    FROM usage_reservations res
    JOIN usage_ledger_accounts a ON a.id = res.account_id AND a.tenant_id = res.tenant_id
   WHERE res.id = p_reservation_id AND res.tenant_id = p_tenant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'reservation % does not exist for tenant %', p_reservation_id, p_tenant_id
      USING ERRCODE = '23503';
  END IF;

  day_start := date_trunc('day', r.cap_window_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  day_end := (date_trunc('day', r.cap_window_at AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC';
  month_start := date_trunc('month', r.cap_window_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  month_end := (date_trunc('month', r.cap_window_at AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC';

  SELECT COALESCE(SUM(e.cost_micros), 0)::bigint INTO used
    FROM usage_events e
   WHERE e.reservation_id = p_reservation_id AND e.tenant_id = p_tenant_id;

  status := r.status;
  IF r.status <> 'reserved' THEN
    reservation_remaining_micros := 0;
    run_remaining_micros := CASE WHEN r.run_max_cost_micros IS NULL THEN NULL ELSE 0 END;
    daily_remaining_micros := CASE WHEN r.daily_cost_cap_micros IS NULL THEN NULL ELSE 0 END;
    monthly_remaining_micros := CASE WHEN r.monthly_cost_cap_micros IS NULL THEN NULL ELSE 0 END;
    RETURN NEXT;
    RETURN;
  END IF;

  -- Other reservations count as in reserve_ledger_usage; this one counts at usage.
  IF r.run_max_cost_micros IS NOT NULL AND r.review_run_id IS NOT NULL THEN
    SELECT COALESCE(SUM(CASE WHEN o.status = 'reserved'
                             THEN GREATEST(o.reserved_cost_micros, e.cost)
                             ELSE e.cost END), 0)::bigint
      INTO run_committed
      FROM usage_reservations o
      CROSS JOIN LATERAL (
        SELECT COALESCE(SUM(ev.cost_micros), 0) AS cost
          FROM usage_events ev
         WHERE ev.tenant_id = o.tenant_id AND ev.reservation_id = o.id) e
     WHERE o.tenant_id = p_tenant_id AND o.account_id = r.account_id
       AND o.review_run_id = r.review_run_id AND o.id <> p_reservation_id;
  END IF;
  IF r.daily_cost_cap_micros IS NOT NULL OR r.monthly_cost_cap_micros IS NOT NULL THEN
    SELECT COALESCE(SUM(c.cost) FILTER (WHERE o.cap_window_at >= day_start
                                          AND o.cap_window_at < day_end), 0)::bigint,
           COALESCE(SUM(c.cost), 0)::bigint
      INTO day_committed, month_committed
      FROM usage_reservations o
      CROSS JOIN LATERAL (
        SELECT CASE WHEN o.status = 'reserved'
                    THEN GREATEST(o.reserved_cost_micros, COALESCE(SUM(ev.cost_micros), 0))
                    ELSE COALESCE(SUM(ev.cost_micros), 0) END AS cost
          FROM usage_events ev
         WHERE ev.tenant_id = o.tenant_id AND ev.reservation_id = o.id) c
     WHERE o.tenant_id = p_tenant_id AND o.account_id = r.account_id
       AND o.cap_window_at >= month_start AND o.cap_window_at < month_end
       AND o.id <> p_reservation_id;
  END IF;

  reservation_remaining_micros := GREATEST(r.reserved_cost_micros - used, 0);
  IF r.run_max_cost_micros IS NOT NULL THEN
    run_remaining_micros := GREATEST(r.run_max_cost_micros - used - run_committed, 0);
  END IF;
  IF r.daily_cost_cap_micros IS NOT NULL THEN
    daily_remaining_micros := GREATEST(r.daily_cost_cap_micros - day_committed - used, 0);
  END IF;
  IF r.monthly_cost_cap_micros IS NOT NULL THEN
    monthly_remaining_micros := GREATEST(r.monthly_cost_cap_micros - month_committed - used, 0);
  END IF;
  RETURN NEXT;
END;
$$;

-- Moving an admitted reservation would rewrite which retained cap window owns it.
CREATE FUNCTION guard_reservation_admission_time()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.cap_window_at IS DISTINCT FROM OLD.cap_window_at THEN
    RAISE EXCEPTION 'reservation admission time is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER usage_reservations_admission_time
  BEFORE UPDATE ON usage_reservations
  FOR EACH ROW EXECUTE FUNCTION guard_reservation_admission_time();
REVOKE ALL ON FUNCTION guard_reservation_admission_time() FROM PUBLIC;
