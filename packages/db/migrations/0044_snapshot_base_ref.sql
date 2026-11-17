-- Existing rows have unknown provenance; never infer it from mutable PR metadata.
ALTER TABLE commit_snapshots ADD COLUMN capture_base_ref text;
ALTER TABLE commit_snapshots ADD CONSTRAINT commit_snapshots_capture_base_ref_size
  CHECK (capture_base_ref IS NULL OR octet_length(capture_base_ref) BETWEEN 1 AND 1024);
