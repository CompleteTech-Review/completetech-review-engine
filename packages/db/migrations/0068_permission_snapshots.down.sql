-- The snapshot is derived, disposable cache data; retain the session itself.
ALTER TABLE identity_sessions
  DROP CONSTRAINT identity_sessions_permission_snapshot_check,
  DROP COLUMN permission_refresh_id,
  DROP COLUMN permission_observed_at,
  DROP COLUMN permission_repositories;
