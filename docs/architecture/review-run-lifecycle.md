# Review run lifecycle

The [replacement engineering contract](../spec/replacement-contract-v1.md) requires review
execution to preserve required work and end nonpassing when it cannot complete.
[The #342 scope decision](https://github.com/CompleteTech-Review/completetech-review-engine/issues/342#issuecomment-6997833766)
keeps the first committed review terminal outcome canonical and tracks transport separately.
This component derives a bounded transition contract from the persisted
[`review_runs` vocabulary](../../packages/db/migrations/0002_review_schema.sql),
the [bounded execution store's outcome projection](../../packages/db/src/review-execution-store.ts),
and the [existing check mapping](../../packages/core/src/state-mapping.ts). It traces to
CTR-REQ-009, CTR-REQ-016, CTR-REQ-017, and CTR-REQ-049. The original §6 source gap
remains open in #236.

| Status      | Forward transitions                           | Decision and reason                                           |
| ----------- | --------------------------------------------- | ------------------------------------------------------------- |
| `admitted`  | `queued`, `running`, `failed`, `cancelled`    | Both null                                                     |
| `queued`    | `running`, `failed`, `cancelled`              | Both null                                                     |
| `running`   | `completed`, `failed`, `blocked`, `cancelled` | Both null                                                     |
| `completed` | None                                          | `blocking`, `non_blocking`, or `incomplete`. Reason is null.  |
| `failed`    | None                                          | `incomplete` with `execution_failed` or `execution_timed_out` |
| `blocked`   | None                                          | `incomplete` with `execution_incomplete`                      |
| `cancelled` | None                                          | `incomplete` with `execution_cancelled`                       |

The transition function accepts an exact replay of the status, decision, and reason.
It rejects regressions and changes to any terminal field. Failure, timeout, and
cancellation can end a review before evidence of evaluation is available. A completed
evaluation retains its decision, including `incomplete` for completed evaluation of
missing required work. `verifying`, `awaiting_developer`, and `skipped` retain their
existing vocabulary and are outside this bounded transition table.

Noncompletion projects through the existing required-work check mapping. Failed and
timed-out execution use `failure`. Cancelled and blocked execution use
`action_required`. All four use `COMMENT` and retain the requested failure mode
alongside the effective `fail_closed` mode.

## Persisted mock execution

The [execution store](../../packages/db/src/review-execution-store.ts) applies
`transitionReviewRun` under the tenant's run lock. It starts only an admitted or
queued run with a null decision. The running state, evidence receipt and terminal
update share a single transaction. A rejected transition or a failed write rolls
back the transaction. A run already marked running or terminal without a receipt
cannot be claimed again by this executor.

Replay validates the input, configuration and evidence digests and checks the
stored outcome against the same transition rules used for the original write.
The receipt distinguishes a timeout from other failures. A disagreement between
the receipt and the run's status or decision stops replay before invoking the
worker. The store never replaces a committed outcome with a later transport result.

The [reference activity](../../apps/worker/src/reference-activities.ts) returns
an incomplete execution receipt with the fixed reason `execution_incomplete` and
an inconclusive decision. A replay returns the same outcome without another review.
The unconfigured worker response lacks a persisted receipt and cannot establish
this outcome. A completed evaluation with an incomplete decision retains its
completed status.

An aborted transaction leaves no execution receipt. The local reference worker
[reconciles a verified service outcome](review-reconciliation.md) for a pinned
Temporal run. If failure or cancellation wins the transaction, the review ends
incomplete. If a committed decision already exists, the worker retains it and
records the transport result separately. A missing service history or unverified
run remains unresolved. The [service fault cases](review-reconciliation.md#service-fault-qualification) exercise this boundary.
