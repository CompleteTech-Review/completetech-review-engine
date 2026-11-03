-- 0011: findings, evidence, votes, resolution history and consensus decisions.
-- A finding belongs to exactly one review run and has exactly one primary owning
-- agent. Evidence records both the source and the assigned level, so a source and
-- level that do not correspond cannot be stored. Votes, evidence, resolution events
-- and consensus revisions are append-only: a disagreement remains inspectable after
-- the final decision and a later consensus is a new revision rather than a rewrite.

CREATE TABLE findings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  review_run_id uuid NOT NULL,
  agent_manifest_id uuid NOT NULL REFERENCES agent_manifests (id) ON DELETE RESTRICT,
  fingerprint text NOT NULL CHECK (length(fingerprint) > 0),
  title text NOT NULL CHECK (length(title) > 0 AND length(title) <= 200),
  body text NOT NULL CHECK (length(body) > 0),
  severity text NOT NULL
    CHECK (severity IN ('blocker', 'high', 'medium', 'low', 'info')),
  evidence_level text NOT NULL
    CHECK (
      evidence_level IN (
        'model_inferred',
        'static_tool',
        'test_reproduced',
        'runtime_verified'
      )
    ),
  confidence double precision NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  file_path text NOT NULL CHECK (length(file_path) > 0),
  line integer CHECK (line IS NULL OR line > 0),
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'resolved', 'dismissed', 'superseded', 'regressed')),
  head_sha text NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  UNIQUE (tenant_id, review_run_id, fingerprint),
  UNIQUE (id, tenant_id),
  UNIQUE (id, review_run_id, tenant_id),
  FOREIGN KEY (review_run_id, tenant_id)
    REFERENCES review_runs (id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE finding_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  finding_id uuid NOT NULL,
  source text NOT NULL CHECK (source IN ('model', 'static_tool', 'test', 'runtime')),
  evidence_level text NOT NULL
    CHECK (
      evidence_level IN (
        'model_inferred',
        'static_tool',
        'test_reproduced',
        'runtime_verified'
      )
    ),
  evidence_tier smallint NOT NULL CHECK (evidence_tier BETWEEN 0 AND 2),
  summary text NOT NULL CHECK (length(summary) > 0),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  observed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (finding_id, tenant_id)
    REFERENCES findings (id, tenant_id) ON DELETE CASCADE,
  CHECK (
    (source = 'model' AND evidence_level = 'model_inferred')
    OR (source = 'static_tool' AND evidence_level = 'static_tool')
    OR (source = 'test' AND evidence_level = 'test_reproduced')
    OR (source = 'runtime' AND evidence_level = 'runtime_verified')
  )
);

CREATE TABLE finding_votes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  finding_id uuid NOT NULL,
  agent_manifest_id uuid NOT NULL REFERENCES agent_manifests (id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) > 0),
  vote text NOT NULL CHECK (vote IN ('agree', 'disagree', 'abstain')),
  severity text NOT NULL
    CHECK (severity IN ('blocker', 'high', 'medium', 'low', 'info')),
  evidence_level text NOT NULL
    CHECK (
      evidence_level IN (
        'model_inferred',
        'static_tool',
        'test_reproduced',
        'runtime_verified'
      )
    ),
  confidence double precision NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  rationale text NOT NULL CHECK (length(rationale) > 0),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (finding_id, tenant_id)
    REFERENCES findings (id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE resolution_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  finding_id uuid NOT NULL,
  event_type text NOT NULL
    CHECK (
      event_type IN (
        'opened',
        'vote_recorded',
        'consensus_reached',
        'dismissed',
        'resolved',
        'reopened',
        'superseded',
        'regressed',
        'override'
      )
    ),
  from_status text
    CHECK (
      from_status IS NULL
      OR from_status IN ('open', 'resolved', 'dismissed', 'superseded', 'regressed')
    ),
  to_status text
    CHECK (
      to_status IS NULL
      OR to_status IN ('open', 'resolved', 'dismissed', 'superseded', 'regressed')
    ),
  actor_type text NOT NULL CHECK (actor_type IN ('user', 'github_app', 'system', 'agent')),
  actor_id text NOT NULL CHECK (length(actor_id) > 0),
  reason text,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (finding_id, tenant_id)
    REFERENCES findings (id, tenant_id) ON DELETE CASCADE,
  CHECK (from_status IS NOT NULL OR to_status IS NOT NULL)
);

CREATE TABLE consensus_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  finding_id uuid NOT NULL,
  review_run_id uuid NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  outcome text NOT NULL CHECK (outcome IN ('accepted', 'rejected', 'inconclusive')),
  severity text NOT NULL
    CHECK (severity IN ('blocker', 'high', 'medium', 'low', 'info')),
  evidence_level text NOT NULL
    CHECK (
      evidence_level IN (
        'model_inferred',
        'static_tool',
        'test_reproduced',
        'runtime_verified'
      )
    ),
  confidence double precision NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  votes_for integer NOT NULL DEFAULT 0 CHECK (votes_for >= 0),
  votes_against integer NOT NULL DEFAULT 0 CHECK (votes_against >= 0),
  votes_abstain integer NOT NULL DEFAULT 0 CHECK (votes_abstain >= 0),
  rationale text NOT NULL CHECK (length(rationale) > 0),
  decided_by text NOT NULL CHECK (length(decided_by) > 0),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  decided_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, finding_id, revision),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (finding_id, review_run_id, tenant_id)
    REFERENCES findings (id, review_run_id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (review_run_id, tenant_id)
    REFERENCES review_runs (id, tenant_id) ON DELETE CASCADE
);

-- A finding's stable identity is frozen. Status, severity, evidence and confidence may
-- be revised as new evidence or a consensus decision arrives; the run, owning agent,
-- fingerprint, location and reviewed SHA may not.
CREATE OR REPLACE FUNCTION prevent_finding_identity_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.review_run_id IS DISTINCT FROM OLD.review_run_id
     OR NEW.agent_manifest_id IS DISTINCT FROM OLD.agent_manifest_id
     OR NEW.fingerprint IS DISTINCT FROM OLD.fingerprint
     OR NEW.file_path IS DISTINCT FROM OLD.file_path
     OR NEW.line IS DISTINCT FROM OLD.line
     OR NEW.head_sha IS DISTINCT FROM OLD.head_sha THEN
    RAISE EXCEPTION 'finding % identity is immutable', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER findings_identity_immutable
  BEFORE UPDATE ON findings
  FOR EACH ROW
  EXECUTE FUNCTION prevent_finding_identity_mutation();

CREATE OR REPLACE FUNCTION prevent_finding_evidence_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'finding_evidence is append-only';
  RETURN NULL;
END;
$$;

CREATE TRIGGER finding_evidence_append_only
  BEFORE UPDATE OR DELETE ON finding_evidence
  FOR EACH ROW
  EXECUTE FUNCTION prevent_finding_evidence_mutation();

CREATE TRIGGER finding_evidence_prevent_truncate
  BEFORE TRUNCATE ON finding_evidence
  FOR EACH STATEMENT
  EXECUTE FUNCTION prevent_finding_evidence_mutation();

CREATE OR REPLACE FUNCTION prevent_finding_vote_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'finding_votes are append-only';
  RETURN NULL;
END;
$$;

CREATE TRIGGER finding_votes_append_only
  BEFORE UPDATE OR DELETE ON finding_votes
  FOR EACH ROW
  EXECUTE FUNCTION prevent_finding_vote_mutation();

CREATE TRIGGER finding_votes_prevent_truncate
  BEFORE TRUNCATE ON finding_votes
  FOR EACH STATEMENT
  EXECUTE FUNCTION prevent_finding_vote_mutation();

CREATE OR REPLACE FUNCTION prevent_resolution_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'resolution_events are append-only';
  RETURN NULL;
END;
$$;

CREATE TRIGGER resolution_events_append_only
  BEFORE UPDATE OR DELETE ON resolution_events
  FOR EACH ROW
  EXECUTE FUNCTION prevent_resolution_event_mutation();

CREATE TRIGGER resolution_events_prevent_truncate
  BEFORE TRUNCATE ON resolution_events
  FOR EACH STATEMENT
  EXECUTE FUNCTION prevent_resolution_event_mutation();

CREATE OR REPLACE FUNCTION prevent_consensus_decision_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'consensus_decisions are append-only';
  RETURN NULL;
END;
$$;

CREATE TRIGGER consensus_decisions_append_only
  BEFORE UPDATE OR DELETE ON consensus_decisions
  FOR EACH ROW
  EXECUTE FUNCTION prevent_consensus_decision_mutation();

CREATE TRIGGER consensus_decisions_prevent_truncate
  BEFORE TRUNCATE ON consensus_decisions
  FOR EACH STATEMENT
  EXECUTE FUNCTION prevent_consensus_decision_mutation();

-- A manifest referenced by a finding is as immutable as one referenced by a run,
-- configuration or fusion group. 0005 keeps its original definition; replacing the
-- function here extends the reference check without editing the applied migration.
CREATE OR REPLACE FUNCTION prevent_referenced_agent_manifest_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  referenced boolean;
BEGIN
  EXECUTE format(
    'SELECT EXISTS (
       SELECT 1 FROM %I.review_run_agents WHERE agent_manifest_id = $1
       UNION ALL
       SELECT 1 FROM %I.agent_configurations WHERE agent_manifest_id = $1
       UNION ALL
       SELECT 1 FROM %I.fusion_group_members WHERE agent_manifest_id = $1
       UNION ALL
       SELECT 1 FROM %I.findings WHERE agent_manifest_id = $1
     )',
    TG_TABLE_SCHEMA,
    TG_TABLE_SCHEMA,
    TG_TABLE_SCHEMA,
    TG_TABLE_SCHEMA
  ) INTO referenced USING OLD.id;

  IF referenced THEN
    RAISE EXCEPTION 'agent manifest % is referenced and is immutable', OLD.id;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE INDEX findings_tenant_fingerprint_idx
  ON findings (tenant_id, fingerprint);
CREATE INDEX findings_tenant_run_status_idx
  ON findings (tenant_id, review_run_id, status);
CREATE INDEX findings_tenant_agent_idx
  ON findings (tenant_id, agent_manifest_id);
CREATE INDEX finding_evidence_tenant_finding_idx
  ON finding_evidence (tenant_id, finding_id, observed_at);
CREATE INDEX finding_votes_tenant_finding_idx
  ON finding_votes (tenant_id, finding_id, created_at);
CREATE INDEX finding_votes_tenant_agent_idx
  ON finding_votes (tenant_id, agent_manifest_id);
CREATE INDEX resolution_events_tenant_finding_idx
  ON resolution_events (tenant_id, finding_id, occurred_at);
CREATE INDEX consensus_decisions_tenant_finding_idx
  ON consensus_decisions (tenant_id, finding_id, revision);
