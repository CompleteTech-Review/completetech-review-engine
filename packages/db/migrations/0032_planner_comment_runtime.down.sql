-- Disable the caller and retain records during ordinary rollback. Destructive
-- downgrade is permitted only when no planner record has ever been retained.
-- The migration owner must inspect all tenants before destructive downgrade.
-- These owner-only DDL changes and the retention guard run in the same migration
-- transaction, so a refusal rolls back the policy changes as well.
ALTER TABLE planner_sessions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE planner_attempts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE planner_receipts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE planner_ignored_deliveries NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM planner_sessions) OR EXISTS (SELECT 1 FROM planner_attempts)
    OR EXISTS (SELECT 1 FROM planner_receipts) OR EXISTS (SELECT 1 FROM planner_ignored_deliveries) THEN
    RAISE EXCEPTION 'retained planner work prevents downgrade';
  END IF;
END $$;
DROP TABLE planner_receipts, planner_dry_run_authorizations, planner_delivery_observations, planner_attempts, planner_ignored_deliveries;
ALTER TABLE planner_sessions DROP CONSTRAINT planner_current_draft_fk;
DROP TABLE planner_drafts, planner_sessions;
DROP FUNCTION preserve_planner_receipt(), preserve_planner_session(), preserve_planner_record();
