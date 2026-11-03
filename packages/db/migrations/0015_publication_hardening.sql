-- 0015: harden the publication/override schema.
-- An override must reference the audit event that authorized it; a review check may only
-- carry a conclusion once it is completed; and customer-facing publication text/payloads
-- have explicit size bounds.

ALTER TABLE overrides
  ALTER COLUMN audit_event_id SET NOT NULL;

ALTER TABLE review_checks
  ADD CONSTRAINT review_checks_conclusion_only_when_completed_check
  CHECK (conclusion IS NULL OR status = 'completed');

ALTER TABLE github_publications
  ADD CONSTRAINT github_publications_body_length_check
  CHECK (body IS NULL OR char_length(body) <= 65535),
  ADD CONSTRAINT github_publications_payload_size_check
  CHECK (octet_length(payload::text) <= 1048576);
