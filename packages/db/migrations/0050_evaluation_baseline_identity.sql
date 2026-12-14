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
