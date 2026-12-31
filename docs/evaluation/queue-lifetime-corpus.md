# Queue lifetime corpus v1

`fixtures/evaluation/queue-lifetime-corpus-v1/corpus.json` contains fictional
normalized snapshots for `reviewQueueRetentionDrainFit`. Independently authored
labels cover upward millisecond rounding for a fractional second, an exact fit,
a one millisecond projected shortfall, already expired age, empty backlog,
unknown oldest age, missing throughput and a large safe integer input whose
backlog-times-1000 intermediate exceeds JavaScript safe `Number` precision.
Expected drain durations and shortfalls are exact decimal strings. Each replay
also checks queue identity, revision and `model_inferred` attribution.

The Vitest replay matches projected shortfall labels one to one and scores them
separately from expired messages. Unknown age and missing capacity are reported
as unavailable and omitted from the precision and recall denominator. The
constructed fixture has 2 true positives, 0 false positives and 0 misses
(precision `1.0`, recall `1.0`). Replacing one predicted shortfall with an exact
fit label gives 1 true positive, 1 false positive and 1 miss (precision and
recall `0.5`), demonstrating rejection of a wrong label. These descriptive
fixture scores do not set a quality floor or regression gate.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/queue-lifetime-corpus.test.ts --maxWorkers=1
```

This replay exercises only synthetic inputs and the offline comparison. It does
not measure a broker, predict message loss, establish operational capacity, or
change production code. Results remain `model_inferred`.
