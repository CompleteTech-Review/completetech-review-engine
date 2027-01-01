# Joint preset quality movement

`presetJointQualityMovementReport` consumes the paired membership produced by
`presetPairedQualityShift`. It classifies every eligible pull request once using the
precision and recall changes together. The occupied cells preserve the PR identities
and left/right finding counts, so a precision gain paired with a recall loss remains
visible even when separate marginal summaries look the same.

## Directions and exact comparison

Each axis is `improved`, `unchanged`, `declined`, or `unavailable`. Precision compares
`TP / (TP + FP)` and recall compares `TP / (TP + FN)` from the paired report's integer
counts. A zero denominator on either selected side makes that axis unavailable for
that PR; the other axis is evaluated independently. Nonzero-denominator fractions are
compared by cross multiplication with `BigInt`, so equivalent fractions such as 1/2
and 2/4 are unchanged without relying on rounded floating point rates.

Only occupied cells are emitted. Each cell includes its PR count and sorted PR rows
with both sides' completed case, TP, FP, and FN counts. `reconciliation` reports paired,
classified, and cell-member totals; all three must agree. Existing exclusions and
unmapped counts are carried through independently and do not enter the cells.

Pair eligibility and coverage still come from `presetPairedQualityShift`; this report
does not change pairing policy, scoring, thresholds, or UI. It is an internal offline
report and performs no I/O. The caller remains responsible for trusted report
provenance and attribution. Tests cover joint outcomes with equal marginal movement,
exact tied fractions, independently unavailable denominators, clean cases, repeated
receipt input, and reversed sides.
