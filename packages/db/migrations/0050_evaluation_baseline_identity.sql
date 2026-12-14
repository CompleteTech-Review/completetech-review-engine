-- Refuse to certify existing mismatched pins; preserve all retained evidence.
-- The migration runs atomically, so a refusal also restores FORCE RLS.
ALTER TABLE eval_runs NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM eval_runs r
    JOIN eval_runs b ON b.tenant_id = r.tenant_id AND b.run_id = r.baseline_run_id
    WHERE r.configuration IS DISTINCT FROM b.configuration
  ) THEN
    RAISE EXCEPTION 'retained evaluation baseline configuration mismatch prevents upgrade' USING ERRCODE='55000';
  END IF;
END;
$$;
ALTER TABLE eval_runs FORCE ROW LEVEL SECURITY;

-- A digest supplied by a caller is not proof that two configurations are equal.
-- Preserve the existing completed, same-corpus and digest checks in 0041.
CREATE FUNCTION evaluation_baseline_configuration_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path TO pg_catalog AS $$
DECLARE baseline_configuration jsonb;
BEGIN
  IF NEW.baseline_run_id IS NOT NULL THEN
    EXECUTE format('SELECT configuration FROM %I.eval_runs WHERE tenant_id=$1 AND run_id=$2', TG_TABLE_SCHEMA)
      INTO baseline_configuration USING NEW.tenant_id, NEW.baseline_run_id;
    IF baseline_configuration IS DISTINCT FROM NEW.configuration THEN
      RAISE EXCEPTION 'evaluation baseline configuration mismatch' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER eval_runs_baseline_configuration_guard BEFORE INSERT ON eval_runs
  FOR EACH ROW EXECUTE FUNCTION evaluation_baseline_configuration_guard();
