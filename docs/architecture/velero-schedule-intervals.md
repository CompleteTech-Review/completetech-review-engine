# Velero schedule intervals

`reviewVeleroScheduleIntervals` compares caller-expanded UTC schedule instants
inside an explicitly bounded window with a caller-supplied maximum gap per
schedule. The caller binds namespace, schedule name, paused state, expansion
completeness, occurrence source identity, maximum gap, and window to the reviewed
snapshot. The helper never parses cron expressions and never contacts a cluster.

## Review contract

- Schedule identity is the exact `(namespace, name)` pair. Equal names in two
  namespaces remain separate assessments.
- An active schedule with `missing` expansion is `missing-expansion`; a paused
  schedule is `paused`. An explicitly incomplete expansion and absent boundary
  observations have separate unknown statuses. Neither is reported as a known
  excessive gap.
- A complete active expansion must include at least one occurrence at or before
  the window start and at or after the window end. This supplies the observations
  needed to bound intervals crossing both edges. Only adjacent intervals
  intersecting the window are considered.
- The largest overlapping interval reports both normalized UTC instants and the
  source identity attached to each. Gaps equal to the supplied maximum are
  `within-limit`; larger gaps are `excessive-gap`. Duplicate timestamps are
  permitted and produce zero length intervals without losing their source IDs.
- Inputs allow at most 1,000 schedules and 10,000 occurrences. Identifiers are
  ASCII strings up to 128 characters, source identities up to 256 characters,
  and maximum gaps are positive safe integer seconds. The window must be a
  positive duration. Dates must be valid UTC instants with seconds and optional
  millisecond precision. Duplicate schedule identities, sparse arrays, malformed
  input, and oversized input throw `invalid normalized input`.
- Results are sorted by namespace/name identity and are marked `model_inferred`.
  This helper reports configuration evidence only; it does not claim schedule
  execution, backup success, restore capability, or recovery point compliance.
  It makes no tool execution claim. No arbitrary cron syntax is interpreted.

The module remains internal to `@ctr/evidence`. Authenticated normalization,
tool-pack execution, cluster access, and runtime backup or restore evidence are
outside this slice.
