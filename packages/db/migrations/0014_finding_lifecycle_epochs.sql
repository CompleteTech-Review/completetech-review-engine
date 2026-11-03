-- 0014: lifecycle epochs so a resolved or rejected finding can be reopened.
-- Each epoch owns one detected event; a reopen opens the next epoch and keeps the
-- previous events as history.

ALTER TABLE resolution_events
  ADD COLUMN epoch integer NOT NULL DEFAULT 1 CHECK (epoch >= 1);

DROP INDEX IF EXISTS resolution_events_detected_once_idx;

CREATE UNIQUE INDEX resolution_events_detected_once_per_epoch_idx
  ON resolution_events (tenant_id, finding_id, epoch)
  WHERE to_lifecycle_state = 'detected';

CREATE INDEX resolution_events_tenant_finding_epoch_idx
  ON resolution_events (tenant_id, finding_id, epoch);

CREATE OR REPLACE FUNCTION apply_finding_lifecycle_event()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  current_state text;
  current_epoch integer;
  current_event_at timestamptz;
  has_detected boolean;
  allowed boolean;
BEGIN
  IF NEW.to_lifecycle_state IS NULL THEN
    RETURN NEW;
  END IF;

  EXECUTE format(
    'SELECT lifecycle_state FROM %I.findings
      WHERE id = $1 AND tenant_id = $2
      FOR UPDATE',
    TG_TABLE_SCHEMA
  ) INTO current_state USING NEW.finding_id, NEW.tenant_id;

  IF current_state IS NULL THEN
    RAISE EXCEPTION 'finding % does not exist for tenant %', NEW.finding_id, NEW.tenant_id
      USING ERRCODE = '23503';
  END IF;

  EXECUTE format(
    'SELECT COALESCE(MAX(epoch), 0) FROM %I.resolution_events
      WHERE tenant_id = $1 AND finding_id = $2 AND to_lifecycle_state IS NOT NULL',
    TG_TABLE_SCHEMA
  ) INTO current_epoch USING NEW.tenant_id, NEW.finding_id;

  EXECUTE format(
    'SELECT MAX(occurred_at) FROM %I.resolution_events
      WHERE tenant_id = $1 AND finding_id = $2 AND to_lifecycle_state IS NOT NULL',
    TG_TABLE_SCHEMA
  ) INTO current_event_at USING NEW.tenant_id, NEW.finding_id;

  IF current_event_at IS NOT NULL AND NEW.occurred_at < current_event_at THEN
    RAISE EXCEPTION 'lifecycle event for finding % is before the previous event',
      NEW.finding_id;
  END IF;

  -- The initial detected event records the already-detected state at epoch 1.
  IF NEW.to_lifecycle_state = 'detected'
     AND current_state = 'detected'
     AND current_epoch = 0
     AND NEW.from_lifecycle_state IS NULL
     AND NEW.epoch = 1 THEN
    RETURN NEW;
  END IF;

  -- A reopen starts the next epoch with a detected event and no from state.
  IF NEW.to_lifecycle_state = 'detected'
     AND NEW.from_lifecycle_state IS NULL
     AND NEW.epoch = current_epoch + 1
     AND current_state IN ('resolved', 'rejected') THEN
    EXECUTE format(
      'UPDATE %I.findings
          SET lifecycle_state = ''detected'', updated_at = now()
        WHERE id = $1 AND tenant_id = $2',
      TG_TABLE_SCHEMA
    ) USING NEW.finding_id, NEW.tenant_id;
    RETURN NEW;
  END IF;

  -- Any other same-epoch detected insert is left to the partial unique index, which
  -- raises 23505 rather than silently creating a second detected event.
  IF NEW.to_lifecycle_state = 'detected' AND NEW.epoch = current_epoch THEN
    RETURN NEW;
  END IF;

  IF NEW.to_lifecycle_state = 'detected' THEN
    RAISE EXCEPTION 'detected event for finding % must open the next epoch', NEW.finding_id;
  END IF;

  IF current_epoch = 0 THEN
    RAISE EXCEPTION 'finding % has no detected event', NEW.finding_id;
  END IF;

  IF NEW.epoch <> current_epoch THEN
    RAISE EXCEPTION 'lifecycle event epoch % does not match current epoch %',
      NEW.epoch, current_epoch;
  END IF;

  -- A finding cannot leave detected before its detected event has been recorded.
  IF current_state = 'detected' THEN
    EXECUTE format(
      'SELECT EXISTS (
         SELECT 1 FROM %I.resolution_events
         WHERE tenant_id = $1 AND finding_id = $2
           AND to_lifecycle_state = ''detected''
           AND epoch = $3
       )',
      TG_TABLE_SCHEMA
    ) INTO has_detected USING NEW.tenant_id, NEW.finding_id, NEW.epoch;
    IF NOT has_detected THEN
      RAISE EXCEPTION 'finding % has no detected event', NEW.finding_id;
    END IF;
  END IF;

  allowed := (
    (current_state = 'detected' AND NEW.to_lifecycle_state = 'verification')
    OR (
      current_state = 'verification'
      AND NEW.to_lifecycle_state IN ('confirmed', 'rejected', 'disputed')
    )
    OR (
      current_state = 'confirmed'
      AND NEW.to_lifecycle_state IN ('published', 'disputed', 'resolved')
    )
    OR (current_state = 'rejected' AND NEW.to_lifecycle_state = 'resolved')
    OR (
      current_state = 'disputed'
      AND NEW.to_lifecycle_state IN ('confirmed', 'rejected', 'resolved')
    )
    OR (
      current_state = 'published'
      AND NEW.to_lifecycle_state IN ('resolved', 'disputed')
    )
  );

  IF NOT allowed THEN
    RAISE EXCEPTION 'illegal finding lifecycle transition % -> %',
      current_state, NEW.to_lifecycle_state;
  END IF;

  IF NEW.from_lifecycle_state IS NOT NULL
     AND NEW.from_lifecycle_state <> current_state THEN
    RAISE EXCEPTION 'lifecycle from state % does not match current state %',
      NEW.from_lifecycle_state, current_state;
  END IF;

  NEW.from_lifecycle_state := current_state;

  EXECUTE format(
    'UPDATE %I.findings
        SET lifecycle_state = $1, updated_at = now()
      WHERE id = $2 AND tenant_id = $3',
    TG_TABLE_SCHEMA
  ) USING NEW.to_lifecycle_state, NEW.finding_id, NEW.tenant_id;

  RETURN NEW;
END;
$$;
