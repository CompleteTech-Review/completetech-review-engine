# dbt snapshot deletion coverage regressions

`reviewDbtSnapshotDeletionRegressions` compares one shared list of required dbt
snapshot `unique_id` values against caller supplied base and head observations.
It calls `reviewDbtSnapshotDeletionCoverage` independently for each revision and
returns both authoritative reports with the evaluator version. IDs remain the
comparison identity, so equal path names for different snapshots never merge.

A regression is established only when the base status is `covered` and the head
status is `current-only`, `missing-path`, or `no-current-coverage`. The result
includes the statuses, paths, and source locations from both revisions. A path
replacement that still evaluates as `covered` is preserved, even when the path
string changes. Multiple distinct coverage records for one ID follow the
underlying evaluator's conflict rule and cannot establish a regression.

## Transition table

| Base status                    | Head status                             | Classification                                                             | Regression kind       |
| ------------------------------ | --------------------------------------- | -------------------------------------------------------------------------- | --------------------- |
| `covered`                      | `covered`                               | `preserved`                                                                | —                     |
| `covered`                      | `current-only`                          | `regression`                                                               | `current-only`        |
| `covered`                      | `missing-path`                          | `regression`                                                               | `missing-path`        |
| `covered`                      | `no-current-coverage`                   | `regression`                                                               | `no-current-coverage` |
| `covered`                      | `conflicting-records`                   | `conflicting-observations`                                                 | —                     |
| `covered`                      | `unknown-evidence` or `unknown-history` | `missing-information`                                                      | —                     |
| Any known non-`covered` status | Any known non-`covered` status          | `pre-existing-gap`                                                         | —                     |
| Any uncertain status           | Any status                              | `conflicting-observations` for a conflict; otherwise `missing-information` | —                     |
| Any known non-`covered` status | `covered`                               | `pre-existing-gap`                                                         | —                     |

The `regressions` list contains only established losses; `transitions` retains
every required ID, including pre-existing gaps and uncertain observations. Both
lists and the underlying evaluator results are deterministic for reordered
requirements and observations. Incomplete inventories remain
`unknown-evidence`; they do not prove path absence. Conflicting duplicates
remain `conflicting-records` and do not become regressions.

All findings are `model_inferred` and apply only to normalized evidence supplied
by the caller. This comparison does not execute dbt, delete records, choose a
retention policy, inspect row contents, or make general lineage claims.
