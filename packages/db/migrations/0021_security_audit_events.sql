-- Unknown-tenant authorization denials have no truthful tenant foreign key.
CREATE TABLE security_audit_events (
  id uuid PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  outcome text NOT NULL DEFAULT 'deny' CHECK (outcome = 'deny'),
  actor_status text NOT NULL CHECK (actor_status IN ('unresolved', 'verified')),
  actor_type text CHECK (actor_type IN ('user', 'github_app', 'system')),
  actor_id text CHECK (length(actor_id) BETWEEN 1 AND 128 AND actor_id ~ '^[A-Za-z0-9_.:@-]+$'),
  action text NOT NULL CHECK (action IN ('unknown', 'review', 'tech_writer')),
  scope text NOT NULL CHECK (scope IN ('unknown', 'tenant', 'repository')),
  reason text NOT NULL CHECK (reason IN ('unauthenticated', 'tenant_unresolved', 'unknown_action', 'access_denied')),
  correlation_id uuid,
  head_sha text CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  CHECK ((actor_status = 'unresolved' AND actor_type IS NULL AND actor_id IS NULL) OR
         (actor_status = 'verified' AND actor_type IS NOT NULL AND actor_id IS NOT NULL))
);

CREATE FUNCTION prevent_security_audit_event_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'security_audit_events are append-only';
END;
$$;
CREATE TRIGGER security_audit_events_append_only BEFORE UPDATE OR DELETE ON security_audit_events
  FOR EACH ROW EXECUTE FUNCTION prevent_security_audit_event_mutation();
CREATE TRIGGER security_audit_events_prevent_truncate BEFORE TRUNCATE ON security_audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_security_audit_event_mutation();
