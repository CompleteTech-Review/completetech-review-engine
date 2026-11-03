-- 0012: GitHub publications, review checks, feedback, suppressions and overrides.
-- Publications and checks are mutable while GitHub reports progress; feedback,
-- overrides and the audit-bearing suppression history are append-only or revocable
-- only through a dedicated field. Suppressions require an expiry and an audit event;
-- overrides require an actor, a reason, a scope and the reviewed SHA.

-- The publication rows carry the run's repository, pull request and head SHA. This
-- composite key lets the foreign key prove that all five values belong together.
ALTER TABLE review_runs
  ADD CONSTRAINT review_runs_id_repo_pr_head_tenant_key
  UNIQUE (id, repository_id, pull_request_id, head_sha, tenant_id);

CREATE TABLE github_publications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  review_run_id uuid NOT NULL,
  repository_id uuid NOT NULL,
  pull_request_id uuid NOT NULL,
  head_sha text NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  kind text NOT NULL CHECK (kind IN ('review', 'check_run', 'status')),
  external_id text,
  url text,
  state text NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'published', 'updated', 'failed')),
  body text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) > 0),
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (id, tenant_id),
  UNIQUE (id, review_run_id, tenant_id),
  FOREIGN KEY (review_run_id, repository_id, pull_request_id, head_sha, tenant_id)
    REFERENCES review_runs (id, repository_id, pull_request_id, head_sha, tenant_id)
    ON DELETE RESTRICT,
  CHECK (state <> 'published' OR published_at IS NOT NULL)
);

CREATE TABLE review_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  review_run_id uuid NOT NULL,
  publication_id uuid,
  name text NOT NULL CHECK (length(name) > 0),
  head_sha text NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'in_progress', 'completed')),
  conclusion text
    CHECK (
      conclusion IS NULL
      OR conclusion IN (
        'success',
        'failure',
        'neutral',
        'cancelled',
        'skipped',
        'timed_out',
        'action_required',
        'stale'
      )
    ),
  output jsonb NOT NULL DEFAULT '{}'::jsonb,
  external_check_id text,
  details_url text,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, review_run_id, name),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (review_run_id, head_sha, tenant_id)
    REFERENCES review_runs (id, head_sha, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (publication_id, review_run_id, tenant_id)
    REFERENCES github_publications (id, review_run_id, tenant_id) ON DELETE RESTRICT,
  CHECK (status <> 'completed' OR conclusion IS NOT NULL),
  CHECK (completed_at IS NULL OR started_at IS NOT NULL)
);

CREATE TABLE feedback_signals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  review_run_id uuid NOT NULL,
  finding_id uuid,
  publication_id uuid,
  signal text NOT NULL
    CHECK (
      signal IN (
        'thumbs_up',
        'thumbs_down',
        'dismiss',
        'resolve',
        'reopen',
        'false_positive'
      )
    ),
  actor_type text NOT NULL CHECK (actor_type IN ('user', 'github_app', 'system')),
  actor_id text NOT NULL CHECK (length(actor_id) > 0),
  comment text,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (finding_id, review_run_id, tenant_id)
    REFERENCES findings (id, review_run_id, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (publication_id, review_run_id, tenant_id)
    REFERENCES github_publications (id, review_run_id, tenant_id) ON DELETE RESTRICT,
  CHECK (finding_id IS NOT NULL OR publication_id IS NOT NULL)
);

CREATE TABLE suppressions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  repository_id uuid,
  finding_id uuid,
  fingerprint text CHECK (fingerprint IS NULL OR length(fingerprint) > 0),
  rule_key text CHECK (rule_key IS NULL OR length(rule_key) > 0),
  scope text NOT NULL CHECK (scope IN ('finding', 'fingerprint', 'rule', 'repository')),
  reason text NOT NULL CHECK (length(reason) > 0),
  created_by text NOT NULL CHECK (length(created_by) > 0),
  audit_event_id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (repository_id, tenant_id)
    REFERENCES repositories (id, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (finding_id, tenant_id)
    REFERENCES findings (id, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (audit_event_id, tenant_id)
    REFERENCES audit_events (id, tenant_id) ON DELETE RESTRICT,
  CHECK (isfinite(created_at)),
  CHECK (isfinite(expires_at) AND expires_at > created_at),
  CHECK (revoked_at IS NULL OR (isfinite(revoked_at) AND revoked_at >= created_at)),
  CHECK (
    (scope = 'finding' AND finding_id IS NOT NULL)
    OR (scope = 'fingerprint' AND fingerprint IS NOT NULL)
    OR (scope = 'rule' AND rule_key IS NOT NULL)
    OR (scope = 'repository' AND repository_id IS NOT NULL)
  )
);

CREATE TABLE overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  review_run_id uuid NOT NULL,
  finding_id uuid NOT NULL,
  rule_key text CHECK (rule_key IS NULL OR length(rule_key) > 0),
  repository_id uuid,
  policy_ref text CHECK (policy_ref IS NULL OR length(policy_ref) > 0),
  actor_type text NOT NULL CHECK (actor_type IN ('user', 'github_app', 'system')),
  actor_id text NOT NULL CHECK (length(actor_id) > 0),
  reason text NOT NULL CHECK (length(reason) > 0),
  scope text NOT NULL CHECK (scope IN ('finding', 'rule', 'repository', 'policy')),
  head_sha text NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  audit_event_id uuid,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (finding_id, review_run_id, tenant_id)
    REFERENCES findings (id, review_run_id, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (review_run_id, head_sha, tenant_id)
    REFERENCES review_runs (id, head_sha, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (repository_id, tenant_id)
    REFERENCES repositories (id, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (audit_event_id, tenant_id)
    REFERENCES audit_events (id, tenant_id) ON DELETE RESTRICT,
  CHECK (
    (scope = 'finding')
    OR (scope = 'rule' AND rule_key IS NOT NULL)
    OR (scope = 'repository' AND repository_id IS NOT NULL)
    OR (scope = 'policy' AND policy_ref IS NOT NULL)
  )
);

-- A suppression is immutable except for the one-way revocation timestamp.
CREATE OR REPLACE FUNCTION freeze_suppression()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.repository_id IS DISTINCT FROM OLD.repository_id
     OR NEW.finding_id IS DISTINCT FROM OLD.finding_id
     OR NEW.fingerprint IS DISTINCT FROM OLD.fingerprint
     OR NEW.rule_key IS DISTINCT FROM OLD.rule_key
     OR NEW.scope IS DISTINCT FROM OLD.scope
     OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.audit_event_id IS DISTINCT FROM OLD.audit_event_id
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     OR NEW.details IS DISTINCT FROM OLD.details
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'suppression % is immutable', OLD.id;
  END IF;
  IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
    RAISE EXCEPTION 'suppression % is already revoked', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER suppressions_freeze
  BEFORE UPDATE ON suppressions
  FOR EACH ROW
  EXECUTE FUNCTION freeze_suppression();

CREATE OR REPLACE FUNCTION prevent_suppression_removal()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'suppressions are retained';
  RETURN NULL;
END;
$$;

CREATE TRIGGER suppressions_prevent_delete
  BEFORE DELETE ON suppressions
  FOR EACH ROW
  EXECUTE FUNCTION prevent_suppression_removal();

CREATE TRIGGER suppressions_prevent_truncate
  BEFORE TRUNCATE ON suppressions
  FOR EACH STATEMENT
  EXECUTE FUNCTION prevent_suppression_removal();

CREATE OR REPLACE FUNCTION prevent_feedback_signal_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'feedback_signals are append-only';
  RETURN NULL;
END;
$$;

CREATE TRIGGER feedback_signals_append_only
  BEFORE UPDATE OR DELETE ON feedback_signals
  FOR EACH ROW
  EXECUTE FUNCTION prevent_feedback_signal_mutation();

CREATE TRIGGER feedback_signals_prevent_truncate
  BEFORE TRUNCATE ON feedback_signals
  FOR EACH STATEMENT
  EXECUTE FUNCTION prevent_feedback_signal_mutation();

CREATE OR REPLACE FUNCTION prevent_override_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'overrides are append-only';
  RETURN NULL;
END;
$$;

CREATE TRIGGER overrides_append_only
  BEFORE UPDATE OR DELETE ON overrides
  FOR EACH ROW
  EXECUTE FUNCTION prevent_override_mutation();

CREATE TRIGGER overrides_prevent_truncate
  BEFORE TRUNCATE ON overrides
  FOR EACH STATEMENT
  EXECUTE FUNCTION prevent_override_mutation();

CREATE INDEX github_publications_tenant_run_idx
  ON github_publications (tenant_id, review_run_id, kind, created_at);
CREATE INDEX github_publications_tenant_state_idx
  ON github_publications (tenant_id, state, created_at);
CREATE INDEX review_checks_tenant_run_idx
  ON review_checks (tenant_id, review_run_id, status);
CREATE INDEX feedback_signals_tenant_finding_idx
  ON feedback_signals (tenant_id, finding_id, created_at);
CREATE INDEX feedback_signals_tenant_publication_idx
  ON feedback_signals (tenant_id, publication_id, created_at);
CREATE INDEX feedback_signals_tenant_run_idx
  ON feedback_signals (tenant_id, review_run_id, created_at);
CREATE INDEX feedback_signals_tenant_signal_idx
  ON feedback_signals (tenant_id, signal, created_at);
CREATE INDEX review_checks_tenant_publication_idx
  ON review_checks (tenant_id, publication_id);
CREATE INDEX suppressions_tenant_fingerprint_idx
  ON suppressions (tenant_id, fingerprint, expires_at);
CREATE INDEX suppressions_tenant_repository_idx
  ON suppressions (tenant_id, repository_id, expires_at);
CREATE INDEX suppressions_tenant_rule_idx
  ON suppressions (tenant_id, rule_key, expires_at);
CREATE INDEX suppressions_tenant_finding_idx
  ON suppressions (tenant_id, finding_id, expires_at);
CREATE INDEX suppressions_tenant_expiry_idx
  ON suppressions (tenant_id, expires_at);
CREATE INDEX suppressions_tenant_audit_idx
  ON suppressions (tenant_id, audit_event_id);
CREATE INDEX overrides_tenant_finding_idx
  ON overrides (tenant_id, finding_id, created_at);
CREATE INDEX overrides_tenant_head_sha_idx
  ON overrides (tenant_id, head_sha);
