-- 0016: deterministic lifecycle ordering when timestamps tie.
-- A monotonically increasing identity value preserves insertion order for events that
-- share an occurred_at value, independent of the host locale or query plan.

ALTER TABLE resolution_events
  ADD COLUMN event_seq bigint GENERATED ALWAYS AS IDENTITY;

CREATE INDEX resolution_events_tenant_finding_seq_idx
  ON resolution_events (tenant_id, finding_id, event_seq);
