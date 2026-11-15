-- Exclusive DDL locks protect migration-owner inspection in this atomic migration.
-- Refusal rolls these temporary owner FORCE changes back rather than bypassing retention.
ALTER TABLE eval_corpora NO FORCE ROW LEVEL SECURITY;
ALTER TABLE eval_runs NO FORCE ROW LEVEL SECURITY;
ALTER TABLE eval_results NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS(SELECT 1 FROM eval_corpora) OR EXISTS(SELECT 1 FROM eval_runs) OR EXISTS(SELECT 1 FROM eval_results) THEN
    RAISE EXCEPTION 'retained evaluation evidence prevents downgrade' USING ERRCODE='55000';
  END IF;
END;
$$;
DROP TABLE eval_results;
DROP TABLE eval_runs;
DROP TABLE eval_corpora;
DROP FUNCTION evaluation_result_guard();
DROP FUNCTION evaluation_run_guard();
DROP FUNCTION evaluation_immutable();
