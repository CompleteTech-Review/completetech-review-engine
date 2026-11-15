-- Disable callers first. Only the actual table-owning migration login may
-- inspect all tenants and remove an entirely empty planner schema. The runner
-- must execute this file in a transaction; a refusal rolls back the RLS changes.
DO $$
DECLARE
  relation text;
  owner_oid oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = current_user);
  relation_oid oid;
BEGIN
  IF current_user <> session_user OR owner_oid IS NULL THEN
    RAISE EXCEPTION 'planner rollback requires the table-owning migration login' USING ERRCODE = '42501';
  END IF;
  FOREACH relation IN ARRAY ARRAY['planner_sessions','planner_drafts','planner_attempts','planner_delivery_observations','planner_dry_run_authorizations','planner_receipts','planner_ignored_deliveries','planner_send_resolutions','planner_comment_fences'] LOOP
    relation_oid := pg_catalog.to_regclass(pg_catalog.format('%I.%I', current_schema(), relation));
    IF relation_oid IS NULL OR NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_class WHERE oid=relation_oid AND relkind='r' AND relowner=owner_oid
    ) THEN
      RAISE EXCEPTION 'planner rollback requires ownership of every planner table' USING ERRCODE = '42501';
    END IF;
  END LOOP;
END $$;
LOCK TABLE planner_sessions, planner_drafts, planner_attempts, planner_delivery_observations,
  planner_dry_run_authorizations, planner_receipts, planner_ignored_deliveries, planner_send_resolutions, planner_comment_fences IN ACCESS EXCLUSIVE MODE;
ALTER TABLE planner_sessions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE planner_drafts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE planner_attempts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE planner_delivery_observations NO FORCE ROW LEVEL SECURITY;
ALTER TABLE planner_dry_run_authorizations NO FORCE ROW LEVEL SECURITY;
ALTER TABLE planner_receipts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE planner_ignored_deliveries NO FORCE ROW LEVEL SECURITY;
ALTER TABLE planner_send_resolutions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE planner_comment_fences NO FORCE ROW LEVEL SECURITY;
-- Fail closed rather than silently applying an RLS-filtered retention check.
SET LOCAL row_security = off;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM planner_sessions) OR EXISTS (SELECT 1 FROM planner_drafts)
    OR EXISTS (SELECT 1 FROM planner_attempts) OR EXISTS (SELECT 1 FROM planner_delivery_observations)
    OR EXISTS (SELECT 1 FROM planner_dry_run_authorizations) OR EXISTS (SELECT 1 FROM planner_receipts)
    OR EXISTS (SELECT 1 FROM planner_ignored_deliveries) OR EXISTS (SELECT 1 FROM planner_send_resolutions)
    OR EXISTS (SELECT 1 FROM planner_comment_fences)
  THEN RAISE EXCEPTION 'retained planner work prevents downgrade' USING ERRCODE = '23514'; END IF;
END $$;
DROP TABLE planner_send_resolutions, planner_receipts, planner_dry_run_authorizations, planner_delivery_observations, planner_comment_fences, planner_attempts, planner_ignored_deliveries;
ALTER TABLE planner_sessions DROP CONSTRAINT planner_current_draft_fk;
DROP TABLE planner_drafts, planner_sessions;
DROP FUNCTION validate_planner_send_resolution(), preserve_planner_receipt(), preserve_planner_session(), preserve_planner_record();
