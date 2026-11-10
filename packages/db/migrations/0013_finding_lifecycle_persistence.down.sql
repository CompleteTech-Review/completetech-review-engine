DROP TRIGGER resolution_events_apply_lifecycle ON resolution_events;
DROP FUNCTION apply_finding_lifecycle_event();
DROP INDEX findings_tenant_lifecycle_state_idx;
DROP INDEX resolution_events_tenant_lifecycle_idx;
DROP INDEX resolution_events_detected_once_idx;
ALTER TABLE resolution_events
  DROP CONSTRAINT resolution_events_event_type_lifecycle_check,
  DROP CONSTRAINT resolution_events_status_or_lifecycle_check,
  DROP CONSTRAINT resolution_events_lifecycle_type_check,
  DROP CONSTRAINT resolution_events_lifecycle_event_requires_target_check,
  DROP COLUMN from_lifecycle_state,
  DROP COLUMN to_lifecycle_state;
ALTER TABLE findings DROP COLUMN lifecycle_state;
ALTER TABLE resolution_events ADD CONSTRAINT resolution_events_event_type_check CHECK (
  event_type IN ('opened', 'vote_recorded', 'consensus_reached', 'dismissed', 'resolved',
                 'reopened', 'superseded', 'regressed', 'override')
);
ALTER TABLE resolution_events ADD CONSTRAINT resolution_events_check
  CHECK (from_status IS NOT NULL OR to_status IS NOT NULL);
