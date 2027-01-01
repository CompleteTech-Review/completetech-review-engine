# Restic daily retention timezone bucket comparison (RecoveryGuard)

`compareResticRetentionTimezoneBuckets` compares daily representatives for the
same caller-supplied synthetic snapshot history under two calendar boundary
configurations. Each snapshot has one stable caller-resolved retention group,
an exact timestamp with offset, and an explicit local `YYYY-MM-DD` day key for
each configuration. The helper selects the latest instant independently within
each group and day.

## Comparison contract

- Snapshot IDs are unique; groups are caller-resolved and remain stable across
  the comparison. The helper does not derive group membership.
- Day keys are supplied by the caller. No timezone database, local clock,
  daylight-saving interpretation, or restic policy parsing is used. Repeated
  local hours are ordered by their exact instants, including their offsets.
- A previously selected snapshot is reported as displaced if it is not selected
  in any after bucket. When a unique newer after representative occupies that
  snapshot's after group/day, its ID and timestamp are returned as the
  replacement. Equal latest instants make a bucket ambiguous and no winner is
  selected. Incomplete history marks observed displacements uncertain.
- Output is capped at 10,000 snapshots and is deterministic. Evidence remains
  `model_inferred`; results describe only the daily rule and do not predict
  actual pruning or evaluate other retention rules.

This offline helper does not invoke restic or access repositories. The supplied
history, local day keys, stable groups, and completeness claim are not verified
against a live system. Live normalization and integration remain open.
