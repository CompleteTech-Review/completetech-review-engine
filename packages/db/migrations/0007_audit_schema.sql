-- 0007: append-only audit events. Actor, action, scope and optional head SHA are
-- recorded; the trigger has no update or delete path, and the tenant FK uses
-- RESTRICT so an audit trail cannot disappear through a cascade.
CREATE TABLE audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  actor_type text NOT NULL CHECK (actor_type IN ('user', 'github_app', 'system')),
  actor_id text NOT NULL CHECK (length(actor_id) > 0),
  actor_login text,
  action text NOT NULL CHECK (length(action) > 0),
  scope text NOT NULL CHECK (length(scope) > 0),
  resource_type text,
  resource_id text,
  head_sha text CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  request_id text,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id)
);

CREATE OR REPLACE FUNCTION prevent_audit_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'audit_events are append-only';
  RETURN NULL;
END;
$$;

CREATE TRIGGER audit_events_append_only
  BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW
  EXECUTE FUNCTION prevent_audit_event_mutation();

CREATE TRIGGER audit_events_prevent_truncate
  BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT
  EXECUTE FUNCTION prevent_audit_event_mutation();

CREATE INDEX audit_events_tenant_time_idx
  ON audit_events (tenant_id, occurred_at DESC);
CREATE INDEX audit_events_tenant_actor_time_idx
  ON audit_events (tenant_id, actor_id, occurred_at DESC);
CREATE INDEX audit_events_action_time_idx
  ON audit_events (action, occurred_at DESC);
CREATE INDEX audit_events_head_sha_idx
  ON audit_events (head_sha)
  WHERE head_sha IS NOT NULL;
