# dbt snapshot interval overlap

`reviewDbtSnapshotIntervalOverlap` compares caller-supplied normalized dbt snapshot validity semantics and point-in-time consumer join bounds across two revisions. Consumers are paired across `before` and `after` by exact `consumerId`, and each consumer is resolved only against the snapshot identified by its exact `snapshotId`. Different snapshots that share column names such as `dbt_valid_from` and `dbt_valid_to` remain isolated.

For enabled, retained consumers whose snapshot has known contiguous version boundaries (`contiguousBoundaries === true`), matching validity column names, and explicit lower and upper bound inclusion on both sides, the helper computes the number of adjacent snapshot versions that match at the shared endpoint:

- Earlier version matches when both `snapshot.upperInclusive` and `consumer.upperInclusive` are `true`.
- Later version matches when both `snapshot.lowerInclusive` and `consumer.lowerInclusive` are `true`.

The resulting match count (`0`, `1`, or `2`) separates ambiguous joins from gaps:

- `overlap-introduced`: `afterMatchCount === 2` when `beforeMatchCount < 2`.
- `existing-overlap`: `beforeMatchCount === 2` and `afterMatchCount === 2`.
- `overlap-resolved`: `beforeMatchCount === 2` and `afterMatchCount === 1`.
- `gap-introduced`: `afterMatchCount === 0` when `beforeMatchCount > 0`.
- `existing-gap`: `beforeMatchCount === 0` and `afterMatchCount === 0`.
- `gap-resolved`: `beforeMatchCount === 0` and `afterMatchCount === 1`.
- `unchanged`: `beforeMatchCount === 1` and `afterMatchCount === 1` (including when a simultaneous consumer correction keeps the effective match count at `1`).

If either side is disabled, the status is `disabled`. If a snapshot is missing, boundary lineage is unknown or non-contiguous, validity columns do not match or are null, or any bound inclusion is null, the match count for that side is `null` and the status is `inconclusive`.

Results are emitted in deterministic `consumerId` order with `evidenceLevel: 'model_inferred'` and `conditionalOnSuppliedModel: true`. The helper uses bounded offline inputs only, does not parse SQL or run dbt, and does not claim duplicate production rows.
