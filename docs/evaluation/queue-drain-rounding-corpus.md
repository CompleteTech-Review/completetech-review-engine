# Queue drain rounding corpus v1

`fixtures/evaluation/queue-drain-rounding-corpus-v1/corpus.json` contains
fictional normalized inputs for `reviewQueueRetentionDrainFit` and independent
expected labels. The resolved cases cover a 1,001 message backlog at 1,000
messages per second with exactly 1,000 ms remaining (a 1 ms shortfall), an exact
fit, and safe integer inputs whose `backlog * 1000` intermediate exceeds
`Number.MAX_SAFE_INTEGER`. Four separate cases cover an already expired oldest
message, an empty queue, unknown oldest age, and missing throughput; these remain
unresolved for duration and shortfall scoring because those budgets cannot be
projected from their inputs.

The Vitest replay checks every output against labels tied to its queue identity.
It independently verifies the rounded-up duration using integer inequalities
`(duration - 1) * rate < backlog * 1000 <= duration * rate`, then checks the
retention boundary and shortfall. Replaying the partial-second case at 1,001
messages per second yields 1,000 ms and zero shortfall. Exact one-to-one labels
produce 3 true positives, 0 false positives, and 0 misses (precision 1.0 and
recall 1.0); the four unresolved cases stay outside those denominators.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/queue-drain-rounding-corpus.test.ts --maxWorkers=1
```

All projections remain `model_inferred`. These fictional offline calculations
are not a load test, runtime measurement, message loss observation, deletion
claim, model quality floor, or release threshold. No external evaluation
repository is changed.
