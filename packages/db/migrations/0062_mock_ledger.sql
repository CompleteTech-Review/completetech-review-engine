-- One synthetic usage observation for a committed developer mock receipt. The
-- receipt is the only entry point: callers gain no general ledger write access.
CREATE FUNCTION post_developer_mock_usage() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE reservation uuid; context_tenant uuid;
BEGIN
  IF NEW.tenant_id <> '4bceca2b-8246-84fa-be81-1d9a5f874e6e'::uuid THEN
    RETURN NEW;
  END IF;
  EXECUTE format('SELECT %I.tenant_context_id()', TG_TABLE_SCHEMA) INTO context_tenant;
  IF context_tenant IS DISTINCT FROM NEW.tenant_id OR
     NEW.configuration->>'mode' IS DISTINCT FROM 'mock' OR
     COALESCE(NEW.configuration->>'configurationVersion','') NOT IN ('mock-v1','mock-observed-v1') OR
     NEW.configuration->>'model' IS DISTINCT FROM 'ctr-mock/heuristic-v1' THEN
    RAISE EXCEPTION 'developer mock ledger binding rejected' USING ERRCODE = '23514';
  END IF;
  EXECUTE format('SELECT id FROM %I.usage_reservations WHERE tenant_id=$1 AND review_run_id=$2 AND account_id=$3 AND idempotency_key=$4 AND requested_units=1 AND requested_cost_micros=0 AND status=''reserved''', TG_TABLE_SCHEMA)
    INTO reservation USING NEW.tenant_id, NEW.review_run_id,
      '3d39710d-53ca-82fb-b034-7b96d8165ad5'::uuid,
      'developer-mock-review:' || NEW.review_run_id::text;
  IF reservation IS NULL THEN
    RAISE EXCEPTION 'developer mock reservation unavailable' USING ERRCODE = '23514';
  END IF;
  EXECUTE format('INSERT INTO %I.usage_events (tenant_id,reservation_id,review_run_id,kind,units,cost_micros,idempotency_key,details) VALUES ($1,$2,$3,''review'',1,0,$4,$5)', TG_TABLE_SCHEMA)
    USING NEW.tenant_id, reservation, NEW.review_run_id,
      'developer-mock-usage:' || NEW.review_run_id::text,
      jsonb_build_object('contract','developer-mock-v1','execution_status',NEW.execution_status,
                         'evidence_digest',NEW.evidence_digest);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION post_developer_mock_usage() FROM PUBLIC;
CREATE TRIGGER developer_mock_usage_after_receipt AFTER INSERT ON review_execution_evidence
  FOR EACH ROW EXECUTE FUNCTION post_developer_mock_usage();
