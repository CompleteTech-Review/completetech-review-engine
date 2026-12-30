# Restic source regressions (RecoveryGuard)

`reviewResticSourceRegressions` compares the same independently supplied required
host and source paths against caller-normalized restic job inventories from a
base revision and a head revision. It only reports paths that were `covered` in
base and no longer have definitive enabled-job coverage in head.

## Regression results

- `newly-excluded`: head has complete, non-uncertain inventory evidence that
  matching jobs exclude the path.
- `disabled-only`: only disabled jobs match the path in head.
- `absent`: no matching job provides or explains coverage in a complete head
  inventory.
- `uncertain`: incomplete inventory, unresolved exclusion patterns, unknown job
  status, or conflicting job identity prevents a definitive conclusion.

Each result retains the base covering job references and the head covering,
excluded, disabled, unknown, and conflicting job references that explain the
comparison. A second enabled job that still covers the path means there is no
regression, even if another job newly excludes it. Host identity remains part
of the source key, so identical paths on different hosts are independent.

The comparison delegates validation, bounds, normalized POSIX path handling,
literal exclusion semantics, and deterministic ordering to
`reviewBackupExclusionCoverage`. Its inputs are not mutated. Both inventories
are checked against the exact same required source set.

## Evidence limits

Coverage is configuration evidence only. The result does not establish that a
backup ran, that a snapshot exists or is intact, or that a restore will succeed.
The helper does not execute backups, read files, inspect credentials, or infer
restore success. Reports carry `model_inferred` evidence level.
