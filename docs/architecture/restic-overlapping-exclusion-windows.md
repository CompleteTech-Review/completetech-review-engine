# Restic overlapping exclusion windows (RecoveryGuard)

`reviewResticOverlappingExclusionWindows` extends `reviewBackupDestinationCoverage`
to find maximal half-open intervals `[startMs, endMs)` within a bounded planning
interval when every eligible restic backup job for a required source and
destination is simultaneously disabled by explicit maintenance windows.

## Semantics and evidence

Source inclusion, literal path exclusions, unresolved exclusions, job status,
identity conflict handling, and opaque destination matching are delegated to
`reviewBackupDestinationCoverage` (and transitively `reviewBackupExclusionCoverage`).
Jobs excluded from the required source, disabled jobs, jobs on different hosts,
and jobs targeting different repositories are not counted as eligible cover.

Each eligible job's maintenance windows are clipped to the bounded planning
interval and merged when overlapping or touching. A sweep over the resulting
boundaries emits maximal half-open intervals during which all eligible jobs are
simultaneously disabled, preserving sorted contributing `JobRef` identities.

Touching windows between different jobs (for example `[0, 50)` and `[50, 100)`)
do not overlap under half-open semantics. Touching windows on the same job are
merged before overlap detection so contiguous maintenance is reported as a single
maximal interval.

## Uncertainty and limitations

Absence-of-overlap claims are withheld (`status: 'unknown'`,
`absenceClaimWithheld: true`) whenever:

- `inventoryComplete` is `false`,
- `windowInventoryComplete` is `false`,
- any eligible covering job is missing a window observation or marks its own
  window inventory incomplete,
- any job or window entry lacks a repository identifier, or
- destination coverage reports uncertain job coverage (such as unknown status,
  unresolved exclusion patterns, or conflicting job identity).

No cron strings or recurrence rules are parsed. All outputs are `model_inferred`
configuration observations only and do not imply a missed backup, snapshot gap,
restore failure, or recovery objective breach. Sandbox wiring, public exports,
and live execution remain out of scope.
