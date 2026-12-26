LOCK TABLE security_audit_events IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM security_audit_events WHERE action = 'workflow_validate') THEN
    RAISE EXCEPTION 'Cannot remove workflow validation audit action while events exist';
  END IF;
END $$;
ALTER TABLE security_audit_events DROP CONSTRAINT security_audit_events_action_check;
ALTER TABLE security_audit_events ADD CONSTRAINT security_audit_events_action_check
  CHECK (action IN ('unknown','review','tech_writer','review_read','session'));
