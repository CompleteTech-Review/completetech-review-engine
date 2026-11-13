-- Terminal aggregate check dispatch, not the full queued/in-progress lifecycle.
-- A persisted sending attempt is never automatically re-created after uncertainty.
CREATE TABLE check_publication_dispatch (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  publication_id uuid NOT NULL,
  review_run_id uuid NOT NULL,
  evidence_digest text NOT NULL CHECK (evidence_digest ~ '^[a-f0-9]{64}$'),
  binding jsonb NOT NULL CHECK (jsonb_typeof(binding) = 'object'),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 1048576),
  external_id text NOT NULL CHECK (length(external_id) BETWEEN 1 AND 255),
  phase text NOT NULL DEFAULT 'prepared' CHECK (phase IN ('prepared','sending','uncertain','published','failed','stale','cancelled')),
  lease_owner uuid,
  lease_can_create boolean NOT NULL DEFAULT false,
  lease_epoch bigint NOT NULL DEFAULT 0 CHECK (lease_epoch >= 0),
  lease_until timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  remote_id bigint CHECK (remote_id > 0),
  remote_url text,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, publication_id),
  UNIQUE (tenant_id, review_run_id),
  FOREIGN KEY (publication_id, review_run_id, tenant_id) REFERENCES github_publications(id, review_run_id, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, review_run_id) REFERENCES review_execution_evidence(tenant_id, review_run_id) ON DELETE RESTRICT,
  CHECK ((lease_owner IS NULL) = (lease_until IS NULL)),
  CHECK ((phase = 'published') = (remote_id IS NOT NULL AND remote_url IS NOT NULL AND published_at IS NOT NULL)),
  CHECK (phase = 'published' OR (remote_id IS NULL AND remote_url IS NULL AND published_at IS NULL)),
  CHECK (phase IN ('sending','uncertain') OR lease_owner IS NULL),
  CHECK (NOT lease_can_create OR (phase = 'sending' AND lease_owner IS NOT NULL))
);

CREATE FUNCTION protect_check_publication_dispatch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'check dispatch evidence cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF ROW(NEW.tenant_id,NEW.publication_id,NEW.review_run_id,NEW.evidence_digest,NEW.binding,NEW.payload,NEW.external_id,NEW.created_at)
     IS DISTINCT FROM ROW(OLD.tenant_id,OLD.publication_id,OLD.review_run_id,OLD.evidence_digest,OLD.binding,OLD.payload,OLD.external_id,OLD.created_at)
     OR NEW.lease_epoch < OLD.lease_epoch
     OR (OLD.phase IN ('published','failed','stale','cancelled') AND NEW IS DISTINCT FROM OLD)
     OR (OLD.phase = 'uncertain' AND NEW.phase NOT IN ('uncertain','published','failed','stale','cancelled')) THEN
    RAISE EXCEPTION 'invalid check dispatch mutation' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER check_publication_dispatch_guard BEFORE UPDATE OR DELETE ON check_publication_dispatch FOR EACH ROW EXECUTE FUNCTION protect_check_publication_dispatch();
ALTER TABLE check_publication_dispatch ENABLE ROW LEVEL SECURITY;
ALTER TABLE check_publication_dispatch FORCE ROW LEVEL SECURITY;
CREATE POLICY ctr_tenant_access ON check_publication_dispatch AS PERMISSIVE FOR ALL TO PUBLIC USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id());
CREATE POLICY ctr_tenant_guard ON check_publication_dispatch AS RESTRICTIVE FOR ALL TO PUBLIC USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id());
CREATE INDEX check_publication_dispatch_due ON check_publication_dispatch(tenant_id,next_attempt_at) WHERE phase IN ('prepared','sending','uncertain');
