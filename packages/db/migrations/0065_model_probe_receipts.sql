-- A probe is an adapter invocation, not proof of the transport or provider terms.
CREATE TABLE model_probe_receipts (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  model_id uuid NOT NULL,
  model_version integer NOT NULL,
  checked_at timestamptz NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('passed', 'failed')),
  profile text NOT NULL CHECK (profile = 'ctr-provider-text-json/v1'),
  evidence text NOT NULL CHECK (evidence = 'adapter-invocation'),
  transport_provenance text NOT NULL CHECK (transport_provenance = 'unattested'),
  input_tokens bigint,
  output_tokens bigint,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, model_id, model_version)
    REFERENCES model_registry_versions(tenant_id, id, version),
  CHECK ((outcome = 'failed' AND input_tokens IS NULL AND output_tokens IS NULL)
    OR (outcome = 'passed' AND input_tokens IS NOT NULL AND output_tokens IS NOT NULL
      AND input_tokens BETWEEN 0 AND 9007199254740991
      AND output_tokens BETWEEN 0 AND 128)),
  CHECK (isfinite(checked_at) AND date_trunc('milliseconds', checked_at) = checked_at)
);
CREATE INDEX model_probe_receipts_model_idx ON model_probe_receipts
  (tenant_id, model_id, model_version, checked_at DESC, id DESC);
CREATE FUNCTION guard_model_probe_receipts() RETURNS trigger
LANGUAGE plpgsql SET search_path TO pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'probe receipts are append-only' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER model_probe_receipts_immutable BEFORE UPDATE OR DELETE ON model_probe_receipts
  FOR EACH ROW EXECUTE FUNCTION guard_model_probe_receipts();
CREATE TRIGGER model_probe_receipts_no_truncate BEFORE TRUNCATE ON model_probe_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION guard_model_probe_receipts();
ALTER TABLE model_probe_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE model_probe_receipts FORCE ROW LEVEL SECURITY;
DO $$
DECLARE predicate text := format('tenant_id = %I.tenant_context_id()', current_schema());
BEGIN
  EXECUTE format('CREATE POLICY ctr_tenant_access ON model_probe_receipts AS PERMISSIVE FOR ALL TO PUBLIC USING (%s) WITH CHECK (%s)', predicate, predicate);
  EXECUTE format('CREATE POLICY ctr_tenant_guard ON model_probe_receipts AS RESTRICTIVE FOR ALL TO PUBLIC USING (%s) WITH CHECK (%s)', predicate, predicate);
END;
$$;
