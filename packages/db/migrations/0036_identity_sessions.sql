-- Tenant-bound OAuth state and sessions. Ciphertext is produced by the trusted
-- identity runtime with tenant/app/session authenticated encryption context.
-- No login, runtime grant or plaintext OAuth credential is created here.
CREATE TABLE identity_oauth_states (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  app_namespace text NOT NULL CHECK (app_namespace IN ('review','planner')),
  github_app_id bigint NOT NULL CHECK (github_app_id > 0),
  state_hash text NOT NULL CHECK (state_hash ~ '^[0-9a-f]{64}$'),
  encrypted_verifier text NOT NULL CHECK (octet_length(encrypted_verifier) BETWEEN 1 AND 16384 AND encrypted_verifier ~ '^v1[.][A-Za-z0-9_-]{1,32}[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]+[.][A-Za-z0-9_-]{22}$'),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL,
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '10 minutes'),
  PRIMARY KEY (tenant_id, app_namespace, github_app_id, state_hash)
);
CREATE TABLE identity_sessions (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  app_namespace text NOT NULL CHECK (app_namespace IN ('review','planner')),
  github_app_id bigint NOT NULL CHECK (github_app_id > 0),
  session_hash text NOT NULL CHECK (session_hash ~ '^[0-9a-f]{64}$'),
  csrf_hash text NOT NULL CHECK (csrf_hash ~ '^[0-9a-f]{64}$'),
  member_id uuid NOT NULL,
  github_user_id bigint NOT NULL CHECK (github_user_id > 0),
  login text NOT NULL CHECK (login ~ '^[A-Za-z0-9-]{1,100}$'),
  encrypted_token text NOT NULL CHECK (octet_length(encrypted_token) BETWEEN 1 AND 16384 AND encrypted_token ~ '^v1[.][A-Za-z0-9_-]{1,32}[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]+[.][A-Za-z0-9_-]{22}$'),
  privilege_fingerprint text NOT NULL CHECK (privilege_fingerprint ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  last_seen_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  token_expires_at timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  CHECK (token_expires_at > created_at AND absolute_expires_at > created_at
    AND absolute_expires_at <= created_at + interval '8 hours'
    AND absolute_expires_at <= token_expires_at),
  CHECK (last_seen_at >= created_at AND last_seen_at <= absolute_expires_at),
  PRIMARY KEY (id),
  UNIQUE (id, tenant_id),
  UNIQUE (tenant_id, app_namespace, github_app_id, session_hash),
  FOREIGN KEY (member_id, tenant_id) REFERENCES members(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX identity_sessions_member_idx ON identity_sessions(tenant_id, member_id);
CREATE INDEX identity_sessions_expiry_idx ON identity_sessions(tenant_id, absolute_expires_at);
CREATE INDEX identity_oauth_states_expiry_idx ON identity_oauth_states(tenant_id, expires_at);

CREATE FUNCTION identity_session_immutable() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF ROW(NEW.id, NEW.tenant_id, NEW.app_namespace, NEW.github_app_id,
    NEW.member_id, NEW.github_user_id, NEW.login, NEW.encrypted_token,
    NEW.created_at, NEW.token_expires_at, NEW.absolute_expires_at)
    IS DISTINCT FROM ROW(OLD.id, OLD.tenant_id, OLD.app_namespace, OLD.github_app_id,
    OLD.member_id, OLD.github_user_id, OLD.login, OLD.encrypted_token,
    OLD.created_at, OLD.token_expires_at, OLD.absolute_expires_at)
    OR NEW.last_seen_at < OLD.last_seen_at
    OR NEW.last_seen_at > clock_timestamp() + interval '1 second'
  THEN RAISE EXCEPTION 'identity session immutable fields changed' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER identity_session_immutable BEFORE UPDATE ON identity_sessions
  FOR EACH ROW EXECUTE FUNCTION identity_session_immutable();

ALTER TABLE identity_oauth_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity_oauth_states FORCE ROW LEVEL SECURITY;
CREATE POLICY ctr_tenant_access ON identity_oauth_states AS PERMISSIVE FOR ALL TO PUBLIC
  USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id());
CREATE POLICY ctr_tenant_guard ON identity_oauth_states AS RESTRICTIVE FOR ALL TO PUBLIC
  USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id());
ALTER TABLE identity_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY ctr_tenant_access ON identity_sessions AS PERMISSIVE FOR ALL TO PUBLIC
  USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id());
CREATE POLICY ctr_tenant_guard ON identity_sessions AS RESTRICTIVE FOR ALL TO PUBLIC
  USING (tenant_id=tenant_context_id()) WITH CHECK (tenant_id=tenant_context_id());

ALTER TABLE security_audit_events DROP CONSTRAINT security_audit_events_action_check;
ALTER TABLE security_audit_events ADD CONSTRAINT security_audit_events_action_check
  CHECK (action IN ('unknown','review','tech_writer','review_read','session'));
