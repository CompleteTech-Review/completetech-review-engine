-- Caller must disable writers and run this downgrade in a transaction.
DO $$
DECLARE relation text; relation_oid oid;
  owner_oid oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname=current_user);
BEGIN
  IF current_user <> session_user OR owner_oid IS NULL THEN
    RAISE EXCEPTION 'interview rollback requires the table-owning migration login' USING ERRCODE='42501';
  END IF;
  FOREACH relation IN ARRAY ARRAY['planner_interviews','planner_interview_engagements','planner_interview_rounds','planner_interview_questions','planner_interview_options','planner_interview_round_seals','planner_interview_completions','planner_interview_observations','planner_interview_answers','planner_sessions'] LOOP
    relation_oid := pg_catalog.to_regclass(pg_catalog.format('%I.%I',current_schema(),relation));
    IF relation_oid IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE oid=relation_oid AND relkind='r' AND relowner=owner_oid) THEN
      RAISE EXCEPTION 'interview rollback requires ownership of every table' USING ERRCODE='42501';
    END IF;
  END LOOP;
END $$;
LOCK TABLE planner_interviews, planner_interview_engagements, planner_interview_rounds,
  planner_interview_questions, planner_interview_options, planner_interview_round_seals,
  planner_interview_completions, planner_interview_observations, planner_interview_answers,
  planner_sessions IN ACCESS EXCLUSIVE MODE;
DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['planner_interviews','planner_interview_engagements','planner_interview_rounds','planner_interview_questions','planner_interview_options','planner_interview_round_seals','planner_interview_completions','planner_interview_observations','planner_interview_answers'] LOOP
    EXECUTE format('ALTER TABLE %I NO FORCE ROW LEVEL SECURITY',relation);
  END LOOP;
END $$;
SET LOCAL row_security=off;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM planner_interviews) OR EXISTS (SELECT 1 FROM planner_interview_engagements)
    OR EXISTS (SELECT 1 FROM planner_interview_rounds) OR EXISTS (SELECT 1 FROM planner_interview_questions)
    OR EXISTS (SELECT 1 FROM planner_interview_options) OR EXISTS (SELECT 1 FROM planner_interview_round_seals)
    OR EXISTS (SELECT 1 FROM planner_interview_completions) OR EXISTS (SELECT 1 FROM planner_interview_observations)
    OR EXISTS (SELECT 1 FROM planner_interview_answers)
  THEN RAISE EXCEPTION 'retained interview history prevents downgrade' USING ERRCODE='23514'; END IF;
END $$;
DROP TABLE planner_interview_answers, planner_interview_observations, planner_interview_completions,
  planner_interview_round_seals, planner_interview_options, planner_interview_questions,
  planner_interview_rounds, planner_interview_engagements, planner_interviews;
DROP FUNCTION validate_planner_interview_record();
ALTER TABLE planner_sessions DROP CONSTRAINT planner_sessions_interview_scope_key;
