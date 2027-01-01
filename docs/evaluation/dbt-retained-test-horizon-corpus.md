# dbt retained test horizon corpus v1

This synthetic corpus measures whether the real `compareDbtTestTimeWindows`
implementation reports newly uncovered retained source intervals when effective
test windows and retention horizons change together. The fixtures need no dbt
execution, customer schemas, or live services.

## Cases and labels

`seeded-unit-normalization-and-identity-scoped-overlap` is the only positive
case. Its before retention and complete check are 84 days, expressed as 84 days
and 12 weeks. Afterward the same retention is expressed as 12 weeks. Two
`accepted_values:events.status` checks overlap at 30 days and 8 weeks, so that
identity covers 8 weeks (56 days), leaving exactly 28 newly uncovered days:
40,320 minutes. A separate 84-day check for `unique:events.account_id` does not
replace coverage for the status check. The expected interval records the source,
check identity, representative test identity, before and after coverage, current
retention, and exact uncovered duration.

`clean-retention-reduction-removes-gap` reduces retention to the same 30 days
covered by its check, so there is no newly uncovered retained interval.
`clean-unchanged-historical-shortfall` has a 30-day check against 60-day
retention both before and after. Because this shortfall predates the change, it
is not labeled as a new finding. `inconclusive-unknown-inherited-filter` expects
an unknown-filter diagnostic and no finding; unresolved effective coverage must
not be scored as a confirmed gap.

## Matching and scores

The Vitest replay invokes `compareDbtTestTimeWindows` for every fixture. A
finding matches a label only when the complete serialized finding is equal,
including source ID, check ID, representative test ID, all three coverage and
retention durations, the newly uncovered minutes, code, and evidence level.
Matching consumes each expected label at most once, so duplicate outputs cannot
reuse one label. Precision and recall use only seeded and clean cases;
inconclusive cases are checked separately for diagnostics and zero findings.
Clean false positives count findings emitted by clean cases.

The current corpus has one true positive, zero false positives, and zero false
negatives: precision 1.0, recall 1.0, and zero clean-case false positives.
These are corpus replay scores, not estimates of performance on real dbt
projects.

## Limits

The inputs are hand-authored synthetic inventories with caller-resolved finite
lookbacks, source assignments, and filter states. They do not validate dbt
manifest parsing, SQL semantics, inherited-filter resolution, test execution or
success, actual retention policy, customer data, or production behavior. The
comparator reports `model_inferred` evidence only. In particular, this corpus
cannot establish that a declared check really runs or that its configured
lookback corresponds to the records a warehouse retains.
