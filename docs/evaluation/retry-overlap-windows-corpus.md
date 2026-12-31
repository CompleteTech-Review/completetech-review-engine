# ResilienceGuard retry overlap windows v1

The [local corpus](../../fixtures/evaluation/retry-overlap-windows-v1/corpus.json)
pairs four synthetic PRs with independently written, complete expected records.
The internal [overlap assessor](../architecture/retry-timeout-overlap-budget.md)
already reports the earliest excess and the peak. This replay checks both against
the same labels in original and reversed attempt order.

| Synthetic PR           | Limit | First excess (ms)         | Earliest peak (ms) |
| ---------------------- | ----: | ------------------------- | ------------------ |
| `coincident-starts`    |     1 | `[1, 3)` initial, retry   | 2 in `[1, 3)`      |
| `long-running-attempt` |     1 | `[2, 4)` initial, retry-1 | 3 in `[4, 6)`      |
| `adjacent-attempts`    |     1 | None                      | 1 in `[0, 2)`      |
| `peak-at-limit`        |     2 | None                      | 2 in `[2, 4)`      |

The test checks a hand-counted time table for each PR by listing active attempts
at each integer millisecond. Work is active when `start <= ms < end`. A change in
participants ends a witness even if the count stays constant. For example, at
4 ms in `peak-at-limit`, retry-2 replaces the initial attempt while retry-1
continues. The count stays at two, so the earlier interval wins the tie.

## Reproduce the score

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/retry-overlap-windows-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

Only `exceeds-limit` records count as positives. A match requires the case ID and
the complete `firstExceeded` witness, including both bounds, ordered attempt IDs
and corresponding source references. Each match consumes one expected record.
Precision is the fraction of actual positives matched. Recall is the fraction
of expected positives matched.

| Run                                                                            | True positives | Extras | Misses | Precision | Recall |
| ------------------------------------------------------------------------------ | -------------: | -----: | -----: | --------: | -----: |
| Four PRs                                                                       |              2 |      0 |      0 |      1.00 |   1.00 |
| Change only the expected end of the long attempt's first excess from 4 to 5 ms |              1 |      1 |      1 |      0.50 |   0.50 |

These scores cover only normalized synthetic inputs with known lifetimes. The
test uses no timers and measures neither runtime concurrency nor the full
specialist. Source binding, external corpus replay in `completetech-review-evals`
and live evaluation remain unverified. The owner retains responsibility for
the per-agent quality floor and regression gate.
