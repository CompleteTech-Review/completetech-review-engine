# Velero schedule restore gaps

`reviewVeleroScheduleRestoreGaps` compares complete normalized inventories of
successful backup copies before and after a schedule change, for the same
caller-supplied protected resources and finite interval. It accepts explicit
completion and expiration instants and a caller-provided maximum age. It does
not parse Velero schedules or access a cluster.

## Supported subset

- Instants must be canonical UTC timestamps with millisecond precision. The
  interval is half-open: `[start, end)`. A copy is modeled as available from
  completion until the earlier of its expiration and completion plus the
  maximum age. Its coverage window is half-open, so a copy expiring exactly
  when a replacement completes leaves no gap.
- Each accepted backup is explicitly marked `success` and names a protected
  resource and destination. This is caller-normalized evidence, not a claim
  that a backup succeeded or that a restore was run.
- The helper sweeps completion, expiration, and maximum-age boundaries. It
  reports all current uncovered intervals and marks the portions that had
  baseline coverage as newly uncovered. Gaps at the interval start are
  reported but are not classified as regressions.
- Complete inventories with no copy for a resource are reported as gaps. If
  either inventory is incomplete, that resource is `unknown`; absence is not
  treated as proof of a gap. Baseline and current inventories are compared
  against the same resource list and interval.
- Inputs are bounded to 1,000 protected resources and 1,000 copies per
  inventory. Resource and destination identifiers are validated. Malformed
  records, invalid dates, duplicate resources, and invalid intervals throw the
  generic `invalid normalized input` error. Output order is deterministic and
  input order does not affect results.
- All outputs are `model_inferred`. Timestamps, resource identity, destination
  identity, success labels, and inventory completeness are supplied by the
  caller and are not authenticated.

This comparator models freshness and expiration only. It does not evaluate
schedule declarations, destination health, backup content, retention policy,
restore readiness, policy changes, sandbox execution, or live integration.
