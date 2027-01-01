# dbt snapshot open-row contract

`reviewDbtSnapshotOpenRowContract` compares caller-supplied normalized dbt snapshot producers and direct downstream consumers across two captures to detect changes to the representation of an open history row (`null` versus an explicit sentinel literal).

## Matching rules

- Producers are paired by exact `unique_id` across `before` and `after`.
- Consumers are bound to a producer strictly by exact `snapshot_id` matching the producer `unique_id` and exact `column` matching the producer `validToColumn`. Unrelated snapshots or other columns sharing the same name never cross-match.
- A `null` open-row representation matches only an `is_null` predicate.
- A `sentinel` open-row representation matches only an `equals` predicate with the exact same literal string. Changing a sentinel to another literal (including a differently formatted timestamp string) breaks an unchanged consumer predicate.
- When both sides match and the producer representation or consumer predicate changed, the status is `synchronized-migration`.
- When either the producer representation or consumer predicate is `unknown`, the status is `unknown-expression`.
- When `lineageComplete` is `false` on either capture, missing consumers and snapshots with zero captured consumers report `incomplete-lineage`; known broken bindings present on both sides are still reported as `contract-broken`.
- If either producer is disabled, the status is `disabled`.
- Every assessment includes producer and consumer source attribution (`file` and `line`) and carries `evidenceLevel: 'model_inferred'`.

## Limitations

- This module is purely offline and operates only on caller-normalized structures. It does not execute SQL, connect to a warehouse, or parse arbitrary SQL expressions.
- It does not infer SQL dialect conversions, casting, or date/timestamp formatting equivalence.
- It does not assume that historical snapshot rows have been backfilled after a representation change.
- It does not change public package exports or register new tools.

## Rollback

This change adds an internal evidence module, its tests, this note, and a changeset without modifying public exports or runtime wiring. To roll back, revert the commit.
