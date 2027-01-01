# Incremental lookback evaluation corpus

`incremental-lookback-corpus-v1` contains fictional paired manifests for
retained incremental models. The replay calls
`compareDbtIncrementalPredicateWindows` directly and compares its complete
finding and diagnostic labels to independently authored expectations. Finding
labels include the package-qualified model ID, event-time column, normalized
required and configured minutes, and evidence category.

The comparable cases cover a newly insufficient window, exact equality after
unit conversion, and a window that was already insufficient before the change.
The one-to-one finding score is 1 true positive, 0 false positives, and 0
misses: precision is 1/1 = 1.00 and recall is 1/1 = 1.00. A deliberately
incorrect configured-minute label yields 0 true positives, 1 false positive,
and 1 miss (precision 0/1 and recall 0/1). The test asserts these measured
values without setting a quality floor.

Six cases are excluded from finding precision and recall because the helper
reports them as unavailable for shortfall comparison: changed late-arrival
requirement, changed event-time column, switch away from incremental
materialization, unsupported calendar durations, a missing requirement, and an
incomplete inventory. Their diagnostic categories are asserted separately.
The incomplete inventory case can still expose a configuration shortfall, but
that finding is not counted as confirmed by this fixture score.

This evaluation exercises caller-decoded configuration only. It does not run
dbt, read SQL or data, establish actual arrival delays, or claim that records
were lost. The fixture measures neither production behavior nor an agent
quality floor; production code and CI policy are unchanged.
