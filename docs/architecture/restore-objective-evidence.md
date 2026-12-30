# Restore objective evidence normalization

`normalizeRestoreObjectiveEvidence` in
`packages/review/src/restore-objective-evidence.ts` converts verified synthetic
restore drill measurements into the normalized snapshot consumed by
`evaluateRecoveryGuardEvidence`.

## Boundaries

- The caller supplies the independently bound `recoveryTarget`, `finding`
  (including `fingerprint`, `headSha` and existing `evidenceLevel`), current
  `scope` (and optional `reviewScope`), snapshot completeness flag and explicit
  `objective` (`rto` and/or `rpo`). No default thresholds are chosen.
- Durations use explicit integer units (`ms` or `s`) and are converted to safe
  integer milliseconds before comparison. Overflow, negative values and
  non-integer values are rejected.
- `elapsedRestoreTime` is compared only with `objective.rto`;
  `dataLossDuration` is compared only with `objective.rpo`. Exact equality is
  treated as `met`, not `exceeded`. Missing measurements or omitted objectives
  produce `unavailable`.
- A measurement is marked `reproduced` only when the drill status is
  `completed`, `recoveryTarget` matches the bound target, `fingerprint` matches
  the finding, `attestedSource` is present and matches `source`, and at least
  one supplied objective is exceeded.
- Test observations can never confer runtime evidence: a measurement is passed
  with `source: 'runtime'` only when both `source` and `attestedSource` are
  `'runtime'`.
- Incomplete and empty snapshots reuse `evaluateRecoveryGuardEvidence` and
  `recoveryGuardCiEvidenceText` unchanged. The shared PipelineGuard evaluator is
  not modified.

## Open work

This module is an offline normalizer over synthetic measurements. It does not
perform restore drills, ingest external CI reports, authenticate source
attestations, or select RPO/RTO policy thresholds. Live intake, delivery and
owner approval for customer restore-drill disclosure remain open under #591 and
its dependencies (#611 and #612).
