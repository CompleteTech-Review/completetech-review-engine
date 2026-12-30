# Backup schedule review (RecoveryGuard)

`reviewBackupSchedules` performs an offline RecoveryGuard configuration check over
caller-normalized Velero schedule observations and independently supplied recovery
requirements. It compares required recovery target IDs against declared schedule
coverage and classifies each required target as `active`, `paused-only`, `absent`,
or `unknown`.

## Contract and semantics

- **Identity**: Schedules are identified by `(namespace, name)` (`namespace/name`).
  Schedules with the same `name` in different namespaces are distinct identities and
  do not conflict.
- **Overlapping schedules**: Multiple distinct schedules may cover the same target.
  If at least one unconflicted active (`paused: false`) schedule explicitly covers
  a target, its status is `active`, and any overlapping paused, unknown-pause, or
  conflicting schedules referencing that target remain listed on the assessment.
- **Paused vs. resumed**: A target covered only by unconflicted paused schedules
  (`paused: true`) is reported as `paused-only` when inventory is complete and no
  uncertainty affects it. Evaluating a later snapshot where the schedule has
  `paused: false` yields `active`.
- **Complete inventory for absence**: `inventoryComplete` is required and never
  defaulted. When `inventoryComplete` is `false`, missing and paused-only coverage
  cannot be proven complete and are classified as `unknown` with
  `incomplete-inventory`.
- **Unknown target membership and paused status**: A schedule with
  `targets: { kind: 'unknown' }` cannot be assumed to exclude any required target;
  it preserves uncertainty (`unknown-target-membership`) for targets without
  confirmed active coverage. A schedule with `paused: 'unknown'` preserves
  uncertainty (`unknown-paused-status`).
- **Conflicting identities**: Duplicate observations with the same `(namespace, name)`
  are deduplicated only when their `paused` status and normalized target set agree.
  Disagreements emit a `ScheduleIdentityConflict` (`paused-mismatch` and/or
  `targets-mismatch`) without choosing a winner, and affected targets without
  confirmed active coverage become `unknown` with `conflicting-schedule-identity`.
- **Determinism and bounds**: At most 1,000 required targets, 1,000 schedule
  observations, 1,000 target IDs per schedule, and 10,000 total target references
  are accepted. Identifiers are bounded ASCII strings (max 128 characters). Sparse
  arrays, duplicate required targets, and malformed records throw a generic
  `invalid normalized input` error without echoing values. Extra properties on
  inputs are ignored and never copied into outputs. Outputs are deterministically
  sorted and inputs are never mutated.

## Evidence level and limitations

All outputs carry `evidenceLevel: 'model_inferred'` and `agentId: 'recovery-guard'`.
Declared schedule coverage cannot demonstrate backup success, recoverability, or
RPO compliance.

This module performs no cluster access, restore drills, backup executions, secret
material inspection, or objective inference. Required targets must be supplied
independently of observed schedules.

## Scope and open integration work

This helper is standalone under `packages/evidence/src/backup-schedule-review.ts`
and is not wired to the package root export, tool-pack sandbox, RecoveryGuard
manifest, or UI. Pinning tool versions in the Tier 0 sandbox, normalizing live or
exported Velero manifests with authenticated provenance, running CI integration,
and confirming final owner decisions on §6/§6A remain open work for their owners.
