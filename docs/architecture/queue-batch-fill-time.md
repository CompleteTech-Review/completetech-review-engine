# Offline queue batch fill time

`reviewQueueBatchFillTime` is an internal offline evidence helper for comparing an explicitly configured minimum dispatch batch size with a caller-declared steady arrival interval and finite flush timeout. Each fixture starts with one message at time zero; later messages arrive at integer interval multiples. A full batch of size `B` is first reached at `(B - 1) * interval` milliseconds.

Inputs are a `queues` array of at most 1,000 records. Each record has a normalized `scope`, `name`, `revision`, source `location` (`file` and optional positive safe integer `line`), positive safe integer `minimumBatchSize`, positive safe integer `arrivalIntervalMilliseconds`, and non-negative safe integer `flushTimeoutMilliseconds`. The three model settings may be omitted; that produces `incomplete-settings`. Identity and source fields are mandatory, extra fields are rejected, and duplicate `(scope, name, revision)` identities are rejected. Results are sorted by scope, name, and revision, and carry `model_inferred` evidence attribution.

The result reports the earliest full-batch time as an exact decimal string, the timeout comparison, and the number of messages whose arrival times are strictly less than the timeout. A timeout at zero therefore has zero messages strictly before it. A full-batch time equal to the timeout is classified as `tie`; no scheduler priority is assumed. `BigInt` keeps derived times and counts exact even when multiplication exceeds JavaScript's safe integer range.

This deterministic fixture says nothing about consumer processing, broker guarantees, measured throughput, or retention projections. It does not parse manifests, infer broker defaults, inspect live queues, or make external calls. The supplied values and source attribution remain the caller's responsibility.

Focused behavior is covered by `packages/evidence/test/queue-batch-fill-time.test.ts`.
