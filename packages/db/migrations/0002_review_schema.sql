-- 0002: webhook delivery, pull-request snapshots and review runs.
-- The review run's composite foreign key binds the run to its commit snapshot, the
-- exact head SHA, its pull request and its repository, so a stale or mismatched SHA
-- cannot be recorded as a run of a different snapshot.

-- 0001 gave repositories tenant-qualified business keys but not the generic
-- (id, tenant_id) key required by the child tables below. The table is small at this
-- stage; on a large table this would take a brief ACCESS EXCLUSIVE lock.
ALTER TABLE repositories
  ADD CONSTRAINT repositories_id_tenant_id_key UNIQUE (id, tenant_id);

CREATE TABLE webhook_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  app_slug text NOT NULL CHECK (length(app_slug) > 0),
  delivery_id text NOT NULL CHECK (length(delivery_id) > 0),
  event text NOT NULL CHECK (length(event) > 0),
  action text,
  payload jsonb NOT NULL,
  signature_valid boolean NOT NULL,
  status text NOT NULL DEFAULT 'received'
    CHECK (status IN ('received', 'processing', 'processed', 'failed', 'ignored')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  UNIQUE (delivery_id),
  UNIQUE (tenant_id, delivery_id),
  UNIQUE (id, tenant_id)
);

CREATE TABLE delivery_reconciliations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  delivery_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'reconciled', 'missing', 'failed')),
  checked_at timestamptz NOT NULL DEFAULT now(),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (id, tenant_id),
  FOREIGN KEY (tenant_id, delivery_id)
    REFERENCES webhook_deliveries (tenant_id, delivery_id) ON DELETE CASCADE
);

CREATE TABLE pull_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  repository_id uuid NOT NULL,
  github_pr_number integer NOT NULL CHECK (github_pr_number > 0),
  title text NOT NULL CHECK (length(title) > 0),
  author_login text NOT NULL CHECK (length(author_login) > 0),
  base_ref text NOT NULL CHECK (length(base_ref) > 0),
  head_ref text NOT NULL CHECK (length(head_ref) > 0),
  state text NOT NULL CHECK (state IN ('open', 'closed', 'merged')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, repository_id, github_pr_number),
  UNIQUE (id, tenant_id),
  UNIQUE (id, repository_id, tenant_id),
  FOREIGN KEY (repository_id, tenant_id)
    REFERENCES repositories (id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE commit_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  repository_id uuid NOT NULL,
  pull_request_id uuid NOT NULL,
  head_sha text NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  base_sha text CHECK (base_sha ~ '^[0-9a-f]{40}$'),
  diff text,
  files jsonb NOT NULL DEFAULT '[]'::jsonb,
  captured_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, repository_id, pull_request_id, head_sha),
  UNIQUE (id, tenant_id),
  UNIQUE (id, head_sha, pull_request_id, repository_id, tenant_id),
  FOREIGN KEY (pull_request_id, repository_id, tenant_id)
    REFERENCES pull_requests (id, repository_id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (repository_id, tenant_id)
    REFERENCES repositories (id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE review_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  repository_id uuid NOT NULL,
  pull_request_id uuid NOT NULL,
  commit_snapshot_id uuid NOT NULL,
  head_sha text NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  status text NOT NULL DEFAULT 'admitted'
    CHECK (
      status IN (
        'admitted',
        'queued',
        'running',
        'verifying',
        'awaiting_developer',
        'completed',
        'skipped',
        'failed',
        'blocked',
        'cancelled'
      )
    ),
  decision text CHECK (decision IN ('blocking', 'non_blocking', 'incomplete')),
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  UNIQUE (id, tenant_id),
  FOREIGN KEY (commit_snapshot_id, head_sha, pull_request_id, repository_id, tenant_id)
    REFERENCES commit_snapshots (id, head_sha, pull_request_id, repository_id, tenant_id)
    ON DELETE RESTRICT,
  FOREIGN KEY (pull_request_id, repository_id, tenant_id)
    REFERENCES pull_requests (id, repository_id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (repository_id, tenant_id)
    REFERENCES repositories (id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX webhook_deliveries_tenant_status_idx
  ON webhook_deliveries (tenant_id, status, received_at);
CREATE INDEX delivery_reconciliations_tenant_delivery_idx
  ON delivery_reconciliations (tenant_id, delivery_id);
CREATE INDEX pull_requests_tenant_repository_state_idx
  ON pull_requests (tenant_id, repository_id, state);
CREATE INDEX commit_snapshots_tenant_repository_idx
  ON commit_snapshots (tenant_id, repository_id, captured_at);
CREATE INDEX commit_snapshots_tenant_pull_request_idx
  ON commit_snapshots (tenant_id, pull_request_id);
CREATE INDEX review_runs_tenant_repository_status_idx
  ON review_runs (tenant_id, repository_id, status, created_at);
CREATE INDEX review_runs_tenant_pull_request_idx
  ON review_runs (tenant_id, pull_request_id);
CREATE INDEX review_runs_tenant_head_sha_idx
  ON review_runs (tenant_id, head_sha);
