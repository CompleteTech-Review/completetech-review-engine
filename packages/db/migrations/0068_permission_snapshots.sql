-- Disposable, session-local cache of repository permissions; credentials remain
-- in the existing encrypted token column and are never stored in this cache.
ALTER TABLE identity_sessions
  ADD COLUMN permission_refresh_id uuid,
  ADD COLUMN permission_observed_at timestamptz,
  ADD COLUMN permission_repositories jsonb,
  ADD CONSTRAINT identity_sessions_permission_snapshot_check CHECK (
    (permission_refresh_id IS NULL AND permission_observed_at IS NULL AND permission_repositories IS NULL)
    OR
    (permission_refresh_id IS NOT NULL AND permission_observed_at IS NOT NULL
      AND isfinite(permission_observed_at)
      AND (permission_repositories IS NULL OR jsonb_typeof(permission_repositories) = 'array'))
  );
