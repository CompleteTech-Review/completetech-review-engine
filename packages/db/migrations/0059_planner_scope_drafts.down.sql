-- Disable writers and execute in a transaction. Never discard retained scopes.
DO $$
DECLARE relation text; relation_oid oid;
  owner_oid oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname=current_user);
BEGIN
  IF current_user <> session_user OR owner_oid IS NULL THEN
    RAISE EXCEPTION 'scope rollback requires the table-owning migration login' USING ERRCODE='42501';
  END IF;
  FOREACH relation IN ARRAY ARRAY['planner_scope_drafts','planner_scope_requirements','planner_scope_recommendations','planner_scope_verifier_checks','planner_scope_posts','planner_interviews'] LOOP
    relation_oid := pg_catalog.to_regclass(pg_catalog.format('%I.%I',current_schema(),relation));
    IF relation_oid IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE oid=relation_oid AND relkind='r' AND relowner=owner_oid) THEN
      RAISE EXCEPTION 'scope rollback requires ownership of every table' USING ERRCODE='42501';
    END IF;
  END LOOP;
END $$;
LOCK TABLE planner_scope_drafts, planner_scope_requirements, planner_scope_recommendations,
  planner_scope_verifier_checks, planner_scope_posts, planner_interviews IN ACCESS EXCLUSIVE MODE;
DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['planner_scope_drafts','planner_scope_requirements','planner_scope_recommendations','planner_scope_verifier_checks','planner_scope_posts'] LOOP
    EXECUTE format('ALTER TABLE %I NO FORCE ROW LEVEL SECURITY',relation);
  END LOOP;
END $$;
SET LOCAL row_security=off;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM planner_scope_drafts) OR EXISTS (SELECT 1 FROM planner_scope_requirements)
    OR EXISTS (SELECT 1 FROM planner_scope_recommendations) OR EXISTS (SELECT 1 FROM planner_scope_verifier_checks)
    OR EXISTS (SELECT 1 FROM planner_scope_posts)
  THEN RAISE EXCEPTION 'retained planner scopes prevent downgrade' USING ERRCODE='23514'; END IF;
END $$;
DROP TABLE planner_scope_posts, planner_scope_verifier_checks, planner_scope_recommendations, planner_scope_requirements, planner_scope_drafts;
DROP FUNCTION validate_planner_scope_insert();
ALTER TABLE planner_interviews DROP CONSTRAINT planner_interviews_scope_key;
