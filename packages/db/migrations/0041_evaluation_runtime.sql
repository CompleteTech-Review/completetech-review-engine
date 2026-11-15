-- The initial executable evaluation contract is a synthetic fixed heuristic mode.
-- Corpora retain hashes/provenance only; source/model bodies do not belong here.
CREATE TABLE eval_corpora (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  corpus_digest text NOT NULL CHECK (corpus_digest ~ '^[0-9a-f]{64}$'),
  provenance jsonb NOT NULL CHECK (jsonb_typeof(provenance) = 'object'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,corpus_digest),
  CHECK ((provenance->>'format' = 'companion-v1+exact-matchers/v1') IS TRUE),
  CHECK ((jsonb_typeof(provenance->'cases') = 'array') IS TRUE),
  CHECK (jsonb_array_length(provenance->'cases') BETWEEN 1 AND 32),
  CHECK (octet_length(provenance::text) <= 131072)
);
CREATE TABLE eval_runs (
  tenant_id uuid NOT NULL,
  run_id uuid NOT NULL,
  corpus_digest text NOT NULL,
  configuration_digest text NOT NULL CHECK (configuration_digest ~ '^[0-9a-f]{64}$'),
  configuration jsonb NOT NULL CHECK (jsonb_typeof(configuration) = 'object'),
  runtime_provenance jsonb NOT NULL CHECK (jsonb_typeof(runtime_provenance) = 'object'),
  baseline_run_id uuid,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running','completed','failed','cancelled','timed_out','incomplete')),
  lease_epoch bigint NOT NULL DEFAULT 1 CHECK (lease_epoch > 0),
  lease_until timestamptz NOT NULL,
  outcome jsonb,
  evidence_digest text CHECK (evidence_digest ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz,
  PRIMARY KEY (tenant_id,run_id),
  FOREIGN KEY (tenant_id,corpus_digest) REFERENCES eval_corpora(tenant_id,corpus_digest) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,baseline_run_id) REFERENCES eval_runs(tenant_id,run_id) ON DELETE RESTRICT,
  CHECK (baseline_run_id IS NULL OR baseline_run_id <> run_id),
  CHECK ((configuration->>'mode' = 'mock-default-v1' AND configuration->>'agent' = 'mock-reviewer'
    AND configuration->>'agentVersion' = '1.0.0' AND configuration->>'model' = 'ctr-mock/heuristic-v1'
    AND configuration->>'preset' = 'default') IS TRUE),
  CHECK ((runtime_provenance->>'runnerVersion' = 'ctr-eval/mock-default-v1') IS TRUE),
  CHECK ((runtime_provenance->>'executableDigest' ~ '^[0-9a-f]{64}$') IS TRUE),
  CHECK (octet_length(configuration::text) <= 4096 AND octet_length(runtime_provenance::text) <= 4096),
  CHECK (((status = 'running' AND outcome IS NULL AND evidence_digest IS NULL AND completed_at IS NULL)
    OR (status <> 'running' AND outcome IS NOT NULL AND evidence_digest IS NOT NULL AND completed_at IS NOT NULL
      AND jsonb_typeof(outcome) = 'object' AND outcome->>'status' = status
      AND ((status = 'completed' AND jsonb_typeof(outcome->'metrics') = 'object')
        OR (status <> 'completed' AND outcome->'metrics' = 'null'::jsonb)))) IS TRUE),
  CHECK (octet_length(outcome::text) <= 16384)
);
CREATE TABLE eval_results (
  tenant_id uuid NOT NULL,
  run_id uuid NOT NULL,
  case_id text NOT NULL CHECK (case_id ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$'),
  result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
  PRIMARY KEY (tenant_id,run_id,case_id),
  FOREIGN KEY (tenant_id,run_id) REFERENCES eval_runs(tenant_id,run_id) ON DELETE RESTRICT,
  CHECK ((result->>'caseId' = case_id) IS TRUE),
  CHECK ((result->>'status' IN ('completed','failed','cancelled','timed_out','incomplete','not_run')) IS TRUE),
  CHECK ((result->>'caseDigest' ~ '^[0-9a-f]{64}$' AND result->>'headDigest' ~ '^[0-9a-f]{64}$') IS TRUE),
  CHECK (((result->>'status' = 'not_run' AND result->'resultDigest' = 'null'::jsonb)
    OR (result->>'status' <> 'not_run' AND result->>'resultDigest' ~ '^[0-9a-f]{64}$')) IS TRUE),
  CHECK ((result ?& ARRAY['caseId','caseDigest','headDigest','resultDigest','status','truePositives','falsePositives','falseNegatives','blockingTruePositives','blockingFalsePositives','expectedFindings','actualFindings','clean','falseBlock','inlineComments','elapsedMs','inputTokens','outputTokens'] AND result - ARRAY['caseId','caseDigest','headDigest','resultDigest','status','truePositives','falsePositives','falseNegatives','blockingTruePositives','blockingFalsePositives','expectedFindings','actualFindings','clean','falseBlock','inlineComments','elapsedMs','inputTokens','outputTokens'] = '{}'::jsonb) IS TRUE),
  CHECK ((jsonb_typeof(result->'truePositives')='number' AND (result->>'truePositives')::numeric BETWEEN 0 AND 1000000000 AND trunc((result->>'truePositives')::numeric)=(result->>'truePositives')::numeric) IS TRUE),
  CHECK ((jsonb_typeof(result->'falsePositives')='number' AND (result->>'falsePositives')::numeric BETWEEN 0 AND 1000000000 AND trunc((result->>'falsePositives')::numeric)=(result->>'falsePositives')::numeric) IS TRUE),
  CHECK ((jsonb_typeof(result->'falseNegatives')='number' AND (result->>'falseNegatives')::numeric BETWEEN 0 AND 1000000000 AND trunc((result->>'falseNegatives')::numeric)=(result->>'falseNegatives')::numeric) IS TRUE),
  CHECK ((jsonb_typeof(result->'blockingTruePositives')='number' AND (result->>'blockingTruePositives')::numeric BETWEEN 0 AND 1000000000 AND trunc((result->>'blockingTruePositives')::numeric)=(result->>'blockingTruePositives')::numeric) IS TRUE),
  CHECK ((jsonb_typeof(result->'blockingFalsePositives')='number' AND (result->>'blockingFalsePositives')::numeric BETWEEN 0 AND 1000000000 AND trunc((result->>'blockingFalsePositives')::numeric)=(result->>'blockingFalsePositives')::numeric) IS TRUE),
  CHECK ((jsonb_typeof(result->'expectedFindings')='number' AND (result->>'expectedFindings')::numeric BETWEEN 0 AND 1000000000 AND trunc((result->>'expectedFindings')::numeric)=(result->>'expectedFindings')::numeric) IS TRUE),
  CHECK ((jsonb_typeof(result->'actualFindings')='number' AND (result->>'actualFindings')::numeric BETWEEN 0 AND 1000000000 AND trunc((result->>'actualFindings')::numeric)=(result->>'actualFindings')::numeric) IS TRUE),
  CHECK ((jsonb_typeof(result->'inlineComments')='number' AND (result->>'inlineComments')::numeric BETWEEN 0 AND 1000000000 AND trunc((result->>'inlineComments')::numeric)=(result->>'inlineComments')::numeric) IS TRUE),
  CHECK ((jsonb_typeof(result->'inputTokens')='number' AND (result->>'inputTokens')::numeric BETWEEN 0 AND 1000000000 AND trunc((result->>'inputTokens')::numeric)=(result->>'inputTokens')::numeric) IS TRUE),
  CHECK ((jsonb_typeof(result->'outputTokens')='number' AND (result->>'outputTokens')::numeric BETWEEN 0 AND 1000000000 AND trunc((result->>'outputTokens')::numeric)=(result->>'outputTokens')::numeric) IS TRUE),
  CHECK ((jsonb_typeof(result->'elapsedMs')='number' AND (result->>'elapsedMs')::numeric BETWEEN 0 AND 120000) IS TRUE),
  CHECK ((jsonb_typeof(result->'clean')='boolean' AND (result->>'clean')::boolean=((result->>'expectedFindings')::numeric=0)) IS TRUE),
  CHECK ((jsonb_typeof(result->'falseBlock')='boolean' AND (NOT (result->>'falseBlock')::boolean OR ((result->>'clean')::boolean AND result->>'status'='completed'))) IS TRUE),
  CHECK (((result->>'blockingTruePositives')::numeric <= (result->>'truePositives')::numeric AND (result->>'blockingFalsePositives')::numeric <= (result->>'falsePositives')::numeric) IS TRUE),
  CHECK (((result->>'inlineComments')::numeric <= (result->>'actualFindings')::numeric) IS TRUE),
  CHECK (((result->>'status'='completed' AND (result->>'truePositives')::numeric+(result->>'falseNegatives')::numeric=(result->>'expectedFindings')::numeric AND (result->>'truePositives')::numeric+(result->>'falsePositives')::numeric=(result->>'actualFindings')::numeric)
    OR (result->>'status'<>'completed' AND (result->>'truePositives')::numeric=0 AND (result->>'falsePositives')::numeric=0 AND (result->>'falseNegatives')::numeric=0 AND (result->>'blockingTruePositives')::numeric=0 AND (result->>'blockingFalsePositives')::numeric=0 AND (result->>'actualFindings')::numeric=0 AND (result->>'inlineComments')::numeric=0 AND NOT (result->>'falseBlock')::boolean)) IS TRUE),
  CHECK ((result->>'status'<>'not_run' OR ((result->>'elapsedMs')::numeric=0 AND (result->>'inputTokens')::numeric=0 AND (result->>'outputTokens')::numeric=0)) IS TRUE),
  CHECK (octet_length(result::text) <= 8192)
);

CREATE FUNCTION evaluation_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'evaluation evidence is immutable' USING ERRCODE='23514';
END;
$$;
-- TRUNCATE bypasses row triggers and RLS, including when reached via CASCADE.
CREATE TRIGGER eval_corpora_no_truncate BEFORE TRUNCATE ON eval_corpora
  FOR EACH STATEMENT EXECUTE FUNCTION evaluation_immutable();
CREATE TRIGGER eval_runs_no_truncate BEFORE TRUNCATE ON eval_runs
  FOR EACH STATEMENT EXECUTE FUNCTION evaluation_immutable();
CREATE TRIGGER eval_results_no_truncate BEFORE TRUNCATE ON eval_results
  FOR EACH STATEMENT EXECUTE FUNCTION evaluation_immutable();
CREATE TRIGGER eval_corpora_immutable BEFORE UPDATE OR DELETE ON eval_corpora
  FOR EACH ROW EXECUTE FUNCTION evaluation_immutable();
CREATE TRIGGER eval_results_immutable BEFORE UPDATE OR DELETE ON eval_results
  FOR EACH ROW EXECUTE FUNCTION evaluation_immutable();

CREATE FUNCTION evaluation_run_guard() RETURNS trigger LANGUAGE plpgsql SET search_path TO pg_catalog AS $$
DECLARE baseline jsonb;
DECLARE expected_count integer;
DECLARE result_count integer;
DECLARE incomplete_count integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'evaluation run cannot be deleted' USING ERRCODE='23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'running' OR NEW.lease_epoch <> 1 OR NEW.lease_until <= clock_timestamp() OR NEW.lease_until > clock_timestamp()+interval '65 seconds' THEN
      RAISE EXCEPTION 'invalid initial evaluation state' USING ERRCODE='23514';
    END IF;
    IF NEW.baseline_run_id IS NOT NULL THEN
      EXECUTE format('SELECT to_jsonb(b) FROM %I.eval_runs b WHERE b.tenant_id=$1 AND b.run_id=$2',TG_TABLE_SCHEMA)
        INTO baseline USING NEW.tenant_id,NEW.baseline_run_id;
      IF baseline IS NULL OR baseline->>'status' <> 'completed'
        OR baseline->>'corpus_digest' <> NEW.corpus_digest
        OR baseline->>'configuration_digest' <> NEW.configuration_digest THEN
        RAISE EXCEPTION 'invalid evaluation baseline' USING ERRCODE='23514';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'running' OR (to_jsonb(NEW)-ARRAY['status','lease_epoch','lease_until','outcome','evidence_digest','completed_at'])
    IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','lease_epoch','lease_until','outcome','evidence_digest','completed_at']) THEN
    RAISE EXCEPTION 'evaluation identity or terminal evidence is immutable' USING ERRCODE='23514';
  END IF;
  IF NEW.status = 'running' THEN
    IF OLD.lease_until > clock_timestamp() OR OLD.lease_epoch = 9223372036854775807
      OR NEW.lease_epoch <> OLD.lease_epoch+1 OR NEW.lease_until <= clock_timestamp() OR NEW.lease_until > clock_timestamp()+interval '65 seconds' THEN
      RAISE EXCEPTION 'invalid evaluation claim' USING ERRCODE='23514';
    END IF;
  ELSE
    IF NEW.lease_epoch <> OLD.lease_epoch OR NEW.lease_until IS DISTINCT FROM OLD.lease_until
      OR OLD.lease_until <= clock_timestamp() THEN
      RAISE EXCEPTION 'stale evaluation lease' USING ERRCODE='23514';
    END IF;
    EXECUTE format('SELECT jsonb_array_length(provenance->''cases'') FROM %I.eval_corpora WHERE tenant_id=$1 AND corpus_digest=$2',TG_TABLE_SCHEMA)
      INTO expected_count USING NEW.tenant_id,NEW.corpus_digest;
    EXECUTE format('SELECT count(*),count(*) FILTER(WHERE result->>''status''<>''completed'') FROM %I.eval_results WHERE tenant_id=$1 AND run_id=$2',TG_TABLE_SCHEMA)
      INTO result_count,incomplete_count USING NEW.tenant_id,NEW.run_id;
    IF result_count IS DISTINCT FROM expected_count OR (NEW.status='completed' AND incomplete_count<>0) THEN
      RAISE EXCEPTION 'evaluation result set is incomplete' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER eval_runs_guard BEFORE INSERT OR UPDATE OR DELETE ON eval_runs
  FOR EACH ROW EXECUTE FUNCTION evaluation_run_guard();

CREATE FUNCTION evaluation_result_guard() RETURNS trigger LANGUAGE plpgsql SET search_path TO pg_catalog AS $$
DECLARE run_document jsonb;
DECLARE corpus_document jsonb;
DECLARE descriptor jsonb;
BEGIN
  EXECUTE format('SELECT to_jsonb(r) FROM %I.eval_runs r WHERE r.tenant_id=$1 AND r.run_id=$2 FOR UPDATE',TG_TABLE_SCHEMA)
    INTO run_document USING NEW.tenant_id,NEW.run_id;
  IF run_document IS NULL OR run_document->>'status'<>'running'
    OR (run_document->>'lease_until')::timestamptz<=clock_timestamp() THEN
    RAISE EXCEPTION 'evaluation is not accepting results' USING ERRCODE='23514';
  END IF;
  EXECUTE format('SELECT provenance FROM %I.eval_corpora WHERE tenant_id=$1 AND corpus_digest=$2',TG_TABLE_SCHEMA)
    INTO corpus_document USING NEW.tenant_id,run_document->>'corpus_digest';
  SELECT value INTO descriptor FROM jsonb_array_elements(corpus_document->'cases')
    WHERE value->>'id'=NEW.case_id;
  IF descriptor IS NULL OR descriptor->>'caseDigest' IS DISTINCT FROM NEW.result->>'caseDigest'
    OR descriptor->>'headDigest' IS DISTINCT FROM NEW.result->>'headDigest'
    OR descriptor->'expectedFindings' IS DISTINCT FROM NEW.result->'expectedFindings' THEN
    RAISE EXCEPTION 'evaluation result identity mismatch' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER eval_results_guard BEFORE INSERT ON eval_results
  FOR EACH ROW EXECUTE FUNCTION evaluation_result_guard();

ALTER TABLE eval_corpora ENABLE ROW LEVEL SECURITY;
ALTER TABLE eval_corpora FORCE ROW LEVEL SECURITY;
ALTER TABLE eval_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE eval_runs FORCE ROW LEVEL SECURITY;
ALTER TABLE eval_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE eval_results FORCE ROW LEVEL SECURITY;
CREATE POLICY ctr_tenant_access ON eval_corpora AS PERMISSIVE FOR ALL TO PUBLIC USING(tenant_id=tenant_context_id()) WITH CHECK(tenant_id=tenant_context_id());
CREATE POLICY ctr_tenant_guard ON eval_corpora AS RESTRICTIVE FOR ALL TO PUBLIC USING(tenant_id=tenant_context_id()) WITH CHECK(tenant_id=tenant_context_id());
CREATE POLICY ctr_tenant_access ON eval_runs AS PERMISSIVE FOR ALL TO PUBLIC USING(tenant_id=tenant_context_id()) WITH CHECK(tenant_id=tenant_context_id());
CREATE POLICY ctr_tenant_guard ON eval_runs AS RESTRICTIVE FOR ALL TO PUBLIC USING(tenant_id=tenant_context_id()) WITH CHECK(tenant_id=tenant_context_id());
CREATE POLICY ctr_tenant_access ON eval_results AS PERMISSIVE FOR ALL TO PUBLIC USING(tenant_id=tenant_context_id()) WITH CHECK(tenant_id=tenant_context_id());
CREATE POLICY ctr_tenant_guard ON eval_results AS RESTRICTIVE FOR ALL TO PUBLIC USING(tenant_id=tenant_context_id()) WITH CHECK(tenant_id=tenant_context_id());
