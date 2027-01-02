# Offline queue batch size floor

`reviewQueueBatchSizeFloor` in `@ctr/evidence` compares two caller-normalized
snapshots. For a consumer that holds each delivery until a full batch forms,
each message occupies one prefetch credit and one in-flight slot. With partial
flushes disabled, the simultaneous delivery cap is
`min(perConsumerPrefetch, availableInFlightSlots)`. Equality fits.

For example, a consumer with prefetch 12, ten slots and a minimum of ten can
hold a full batch under those bounds. Reducing its slots to nine yields
`newly-impossible` with `cap` 9 and `limitingBound` of `in-flight-slots`.
Lowering the minimum to nine in the following revision yields `repaired`.

## Inputs

Supply `before` and `after` arrays of at most 1,000 policies each. Each policy
requires a `queue` object with `scope` and `name`, a `consumer` name, a `revision`
and a `location` with `file` and optional positive safe integer `line`. Strings
are trimmed and must be nonblank. The limits before trimming are 512 characters
for each identity component, 256 for revisions and 1,024 for files. Each array
must describe a single revision. Duplicate identities within a revision,
unexpected fields and malformed values fail the whole review.

| Policy field             | Accepted values                                                                                                       |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `perConsumerPrefetch`    | Non-negative safe integer message limit dedicated to this consumer                                                    |
| `availableInFlightSlots` | Non-negative safe integer slots available to this batch, `shared` for an unknown allocation from a pool, or `unknown` |
| `minimumBatchSize`       | Positive safe integer message count                                                                                   |
| `partialFlush`           | `disabled`, `timer` or `unknown`                                                                                      |
| `acknowledgement`        | `after-batch`, `before-batch`, `other` or `unknown`                                                                   |

Zero means a literal hard limit of zero. Omit any setting whose normalized
value is unavailable, including broker-specific sentinel values, unlimited
prefetch or prefetch shared across consumers. The caller must establish the
hard bounds for the whole collection period. A transient free-slot reading
cannot establish one.

## Results and limits

Only identities present in both arrays produce observations, sorted by queue
scope, queue name and consumer. Each observation carries `model_inferred`
evidence and separate `before` and `after` assessments with revision, file and
optional line. Comparable assessments retain the three counts, cap and limiting
bound (`prefetch`, `in-flight-slots` or `both`). Only a transition from `fits`
to `impossible` yields `newly-impossible`. The other outcomes for comparable
pairs are `already-impossible`, `repaired` and `fits`.

The helper checks for timer dispatch, shared slots and acknowledgement modes
other than acknowledgement after batch formation, in that order. These yield
`timer-flush`, `shared-capacity` and `other-acknowledgement` respectively.
Remaining unknown or omitted settings yield `incomplete-settings`. These
assessments have no computed cap. A non-comparable current assessment supplies
the observation code directly. If only the baseline is non-comparable, the
code is `baseline-unverified`.

Callers must authorize the inputs and verify their source and revision binding.
This internal helper does not parse manifests, infer broker defaults, inspect
queues, model timer scheduling or forecast throughput. A fitting cap alone
cannot guarantee delivery or progress. The synthetic cases in
`packages/evidence/test/queue-batch-size-floor.test.ts` exercise configuration
comparisons only.
