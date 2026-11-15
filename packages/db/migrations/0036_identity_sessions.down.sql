-- Retained sessions/state and the new append-only denial actions cannot be erased
-- by an ordinary code rollback. Disable identity endpoints and follow retention
-- policy first; do not delete audit history merely to make a rollback pass.
LOCK TABLE identity_sessions, identity_oauth_states, security_audit_events IN ACCESS EXCLUSIVE MODE;
ALTER TABLE identity_sessions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE identity_oauth_states NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM identity_sessions) OR EXISTS (SELECT 1 FROM identity_oauth_states)
    OR EXISTS (SELECT 1 FROM security_audit_events WHERE action IN ('review_read','session'))
  THEN RAISE EXCEPTION 'identity session rollback requires no retained identity data' USING ERRCODE = '23514'; END IF;
END $$;
ALTER TABLE identity_sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE identity_oauth_states FORCE ROW LEVEL SECURITY;
ALTER TABLE security_audit_events DROP CONSTRAINT security_audit_events_action_check;
ALTER TABLE security_audit_events ADD CONSTRAINT security_audit_events_action_check
  CHECK (action IN ('unknown','review','tech_writer'));
DROP TABLE identity_sessions;
DROP FUNCTION identity_session_immutable();
DROP TABLE identity_oauth_states;
