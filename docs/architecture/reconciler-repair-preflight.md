# Paged view repair preflight validation

`scripts/reconciler_paged_view_repair.py` validates caller-supplied
confirmation metadata before allowing any page read or setting write in
`repair_paged_view_setting`. Previously, only reused observation IDs were
rejected up front; blank readback IDs, invalid timestamps, reversed capture
order, or stale/future readback timestamps could allow a mutation before
confirmation failed.

## Preflight rules

Before calling `repair_view_setting`, the adapter reuses the same bounds and
helpers as `planning_view_pages` and `reconciler_view_repair`:

- `authorization` must be a `RepairAuthorization` with a finite non-negative
  `max_age_seconds`, and `now` must be a finite number (rejecting booleans,
  `NaN`, infinities, and non-numeric values via `_is_finite_number`).
- `max_pages` and `max_views` default to `DEFAULT_MAX_PAGES` and
  `DEFAULT_MAX_VIEWS` from `planning_view_pages` and must be positive `int`
  values (not booleans or floats).
- Both `pre_observation_id` and `readback_observation_id` must be nonempty
  `str` values after stripping whitespace, and must differ.
- Both `pre_observed_at` and `readback_observed_at` must be finite numbers.
- Capture times must not be reversed: `readback_observed_at >= pre_observed_at`.
  Equal timestamps are permitted, matching `reconciler_view_repair`.
- Both capture times must pass `_is_fresh(observed_at, now, max_age_seconds)`,
  which is inclusive on both edges (`0 <= now - observed_at <= max_age_seconds`).

Any preflight failure returns `status='denied'`, `applied=False`,
`receipt=None`, and performs zero page reads and zero writes.

## Post-apply validation

Preflight does not replace verification of the pages actually returned after
apply. On both the pre-write read and the read-back, `collect_view_pages`
independently validates project binding, observation binding, cursor continuity,
`has_next_page`, view schemas, observable settings, and page/view limits. A
malformed second page in the read-back still yields
`status='failed_confirmation'`, `reason='readback_incomplete'`, and
`receipt=None`.

## Trusted clock assumptions and limits

Observation IDs, capture times (`pre_observed_at`, `readback_observed_at`),
and verification time (`now`) are caller-supplied trusted metadata. The adapter
does not read a wall clock, authenticate timestamps, or protect against clock
skew or forged metadata from a caller or upstream source.

Live GitHub App registration, authenticated Project v2 transport, atomic
conditional writes, and durable audit storage remain open outside this offline
adapter.
