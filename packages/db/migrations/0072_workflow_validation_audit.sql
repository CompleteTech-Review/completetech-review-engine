ALTER TABLE security_audit_events DROP CONSTRAINT security_audit_events_action_check;
ALTER TABLE security_audit_events ADD CONSTRAINT security_audit_events_action_check
  CHECK (action IN ('unknown','review','tech_writer','review_read','workflow_validate','session'));
