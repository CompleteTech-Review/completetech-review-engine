# Velero schedule regressions

`reviewVeleroScheduleRegressions` compares two caller-normalized Velero schedule
inventories against one fixed, independently supplied list of required recovery
targets. It uses `reviewBackupSchedules` to classify each snapshot, then reports a
regression only when a target had active coverage in the baseline and has no active
coverage in the current inventory. A distinct current schedule can preserve coverage.

## Input assumptions and outcomes

- The caller binds both inventories, their completeness assertions, and the same
  required target list to the intended snapshots. This helper does not authenticate
  provenance or infer targets from observed schedules.
- Schedule identity is `(namespace, name)`. Contributing baseline and current schedule
  references keep both fields, so equal names in separate namespaces remain distinct.
- Current `paused-only` means known complete discovery found paused schedules and no
  active schedule. `absent` means known complete discovery found no applicable
  schedule. `unknown` preserves incomplete discovery, unknown target membership or
  pause status, and conflicting duplicate identities.
- A target that was paused, absent, or unknown in the baseline is not a regression:
  the comparison cannot establish that active coverage was lost.
- Inputs inherit the bounds and validation of `reviewBackupSchedules`: at most 1,000
  required targets and schedules per inventory, at most 1,000 target references per
  schedule, 10,000 references per inventory, and bounded ASCII identifiers. Invalid
  normalized records fail with a generic error. Results are sorted deterministically.

## Evidence and limits

Reports carry `model_inferred` evidence. Schedule configuration does not establish
successful backups, retention, RPO, or recovery readiness. The module does not parse
cron expressions, access a cluster, execute tools, publish shared exports, or make CI
claims. Inventory completeness and normalization remain caller responsibilities.
