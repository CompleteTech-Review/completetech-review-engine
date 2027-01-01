# Restore objective revision replay

`replayRestoreObjectiveRevision` in
`packages/review/src/restore-objective-revision-replay.ts` compares the same
isolated restore drill observations under two explicitly supplied objective
revisions (`baselineObjective` and `proposedObjective`).

## Behavior

- Parses input strictly once and freezes an immutable snapshot of `scope`,
  optional `reviewScope`, `complete`, `recoveryTarget`, `finding`, and `drills`
  (including each `isolationAttestation`).
- Calls `normalizeRestoreDrillTimepoints` twice with that exact snapshot,
  varying only the supplied objective set (`baselineObjective` vs
  `proposedObjective`).
- Classifies each RTO and RPO comparison separately as:
  - `unchanged`: both revisions define the objective and produce the same
    verdict (including equivalent millisecond and second thresholds and equality
    at the threshold).
  - `changed`: both revisions define the objective, both measurements are
    available, and the verdict flipped solely because of the proposed objective.
  - `added`: omitted in the baseline revision and supplied in the proposed
    revision.
  - `removed`: supplied in the baseline revision and omitted in the proposed
    revision.
  - `unavailable`: missing/reversed timepoints prevent a verdict or the
    objective is omitted in both revisions.
- Retains the baseline evaluation as `originalEvidence` and at the top-level
  `evidenceLevel`, `ciEvidence`, and `text` fields. Proposed results stay
  isolated under `hypotheticalProposed` and per-drill
  `hypotheticalProposedReproduced`, so hypothetical verdicts never promote a
  finding.

## Verification

`packages/review/test/restore-objective-revision-replay.test.ts` covers:

- Equivalent `ms` and `s` thresholds and exact threshold equality.
- Tightening by 1 ms from equality (`met` to `exceeded`) without promoting the
  finding.
- One tightened and one relaxed limit on the same drill, plus relaxation-only
  replay retaining baseline evidence.
- Added, removed, and unavailable objectives kept distinct.
- Missing timepoints, unverified isolation, incomplete drill status, and
  incomplete snapshots (`complete: false`).
- Stale heads, unsafe integer duration overflow, and post-call input mutation
  isolation.

## Boundary

This module is internal to `@ctr/review` and offline only. It does not perform
restore operations, choose business objectives, write configuration, verify
real isolation attestations, or establish live CI evidence intake. Owner
approval for customer-authorized evidence disclosure and live intake remains
open under #591 and its dependencies.
