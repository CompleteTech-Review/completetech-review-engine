-- 0013: persist the finding lifecycle and its ResolutionEvents.
-- The finding keeps its current lifecycle state; resolution_events gains the lifecycle
-- from/to columns and the lifecycle event vocabulary. A BEFORE INSERT trigger validates
-- the transition, fills from_lifecycle_state, and updates the finding atomically.

ALTER TABLE findings
  ADD COLUMN lifecycle_state text NOT NULL DEFAULT 'detected'
    CHECK (
      lifecycle_state IN (
        'detected',
        'verification',
        'confirmed',
        'rejected',
        'disputed',
        'published',
        'resolved'
      )
    );

ALTER TABLE resolution_events
  ADD COLUMN from_lifecycle_state text
    CHECK (
      from_lifecycle_state IS NULL
      OR from_lifecycle_state IN (
        'detected',
        'verification',
        'confirmed',
        'rejected',
        'disputed',
        'published',
        'resolved'
      )
    ),
  ADD COLUMN to_lifecycle_state text
    CHECK (
      to_lifecycle_state IS NULL
      OR to_lifecycle_state IN (
        'detected',
        'verification',
        'confirmed',
        'rejected',
        'disputed',
        'published',
        'resolved'
      )
    );

-- Replace the old event-type constraint without depending on its generated name.
DO $$
DECLARE
  constraint_name text;
BEGIN
  FOR constraint_name IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'resolution_events'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%event_type%'
  LOOP
    EXECUTE format('ALTER TABLE resolution_events DROP CONSTRAINT %I', constraint_name);
  END LOOP;
END;
$$;

ALTER TABLE resolution_events
  ADD CONSTRAINT resolution_events_event_type_lifecycle_check CHECK (
    event_type IN (
      'opened',
      'vote_recorded',
      'consensus_reached',
      'dismissed',
      'resolved',
      'reopened',
      'superseded',
      'regressed',
      'override',
      'detected',
      'verification_started',
      'confirmed',
      'rejected',
      'disputed',
      'published'
    )
  );

-- Replace the status-only "at least one" constraint with an exclusive status-or-lifecycle
-- constraint. A row is either a finding-status event or a lifecycle transition.
DO $$
DECLARE
  constraint_name text;
BEGIN
  FOR constraint_name IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'resolution_events'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%from_status IS NOT NULL%'
      AND pg_get_constraintdef(oid) LIKE '%to_status IS NOT NULL%'
  LOOP
    EXECUTE format('ALTER TABLE resolution_events DROP CONSTRAINT %I', constraint_name);
  END LOOP;
END;
$$;

ALTER TABLE resolution_events
  ADD CONSTRAINT resolution_events_status_or_lifecycle_check CHECK (
    (
      to_lifecycle_state IS NOT NULL
      AND from_status IS NULL
      AND to_status IS NULL
    )
    OR (
      to_lifecycle_state IS NULL
      AND (from_status IS NOT NULL OR to_status IS NOT NULL)
    )
  );

ALTER TABLE resolution_events
  ADD CONSTRAINT resolution_events_lifecycle_type_check CHECK (
    to_lifecycle_state IS NULL
    OR (to_lifecycle_state = 'detected' AND event_type = 'detected')
    OR (to_lifecycle_state = 'verification' AND event_type = 'verification_started')
    OR (to_lifecycle_state = 'confirmed' AND event_type = 'confirmed')
    OR (to_lifecycle_state = 'rejected' AND event_type = 'rejected')
    OR (to_lifecycle_state = 'disputed' AND event_type = 'disputed')
    OR (to_lifecycle_state = 'published' AND event_type = 'published')
    OR (to_lifecycle_state = 'resolved' AND event_type = 'resolved')
  );

CREATE OR REPLACE FUNCTION apply_finding_lifecycle_event()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  current_state text;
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

  -- The initial detected event records the already-detected state.
  IF NEW.to_lifecycle_state = 'detected'
     AND current_state = 'detected'
     AND NEW.from_lifecycle_state IS NULL THEN
    RETURN NEW;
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

CREATE TRIGGER resolution_events_apply_lifecycle
  BEFORE INSERT ON resolution_events
  FOR EACH ROW
  EXECUTE FUNCTION apply_finding_lifecycle_event();

CREATE INDEX findings_tenant_lifecycle_state_idx
  ON findings (tenant_id, lifecycle_state);
CREATE INDEX resolution_events_tenant_lifecycle_idx
  ON resolution_events (tenant_id, to_lifecycle_state)
  WHERE to_lifecycle_state IS NOT NULL;
