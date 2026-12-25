-- Disable ingestion first. Existing rows and the 0048 retention guards survive.
DO $rollback$
BEGIN
  DROP TRIGGER payment_provider_events_initial_state ON payment_provider_events;
  DROP FUNCTION guard_payment_event_initial_state();
END;
$rollback$;
