-- Admission must establish a fresh event. Only later transitions may process it.
-- This trigger does not rewrite existing events or grant access to any tenant.
CREATE FUNCTION guard_payment_event_initial_state()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM 'received' OR NEW.attempts IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'invalid initial payment event state' USING ERRCODE = '23514';
  END IF;
  NEW.received_at := statement_timestamp();
  RETURN NEW;
END;
$$;

CREATE TRIGGER payment_provider_events_initial_state
  BEFORE INSERT ON payment_provider_events
  FOR EACH ROW EXECUTE FUNCTION guard_payment_event_initial_state();
