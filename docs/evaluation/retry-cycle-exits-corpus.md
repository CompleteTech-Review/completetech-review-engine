# JourneyWise retry cycle exits corpus v1

The [local corpus](../../fixtures/evaluation/retry-cycle-exits-corpus-v1/corpus.json)
contains six synthetic pairs of normalized journey revisions. Run the focused
replay from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/retry-cycle-exits-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

## What changes in each flow

[compareJourneyErrorRetryLoops](../architecture/journey-error-retry-loop.md)
skips a component if all edges in its selected witness were already user
retries. Each checkout head therefore adds the same
`review → declined` shortcut to the existing `declined → review → verify → declined`
cycle. The original exit was `declined → cancel`.

| Case               | Head revision                                                                                                          | Observed errors    |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `last-exit-lost`   | Checkout loses its only safe exit.                                                                                     | `declined`         |
| `moved-exit`       | `verify → cancel` keeps the exit reachable outside the shorter witness.                                                | None               |
| `unreachable-exit` | Only the disconnected `help` branch leads to `cancel`.                                                                 | `declined`         |
| `inner-self-loop`  | The draft loses access to `saved`. The witness is `error → error` inside the two-state component.                      | `error`            |
| `shared-errors`    | On overlapping loops, `card` loses `receipt` and `zip` loses both `receipt` and `cancel`. `timeout` never had an exit. | `card`, `zip`      |
| `incomplete-head`  | The checkout graph matches `last-exit-lost` with an incomplete head.                                                   | None, inconclusive |

## Measured results

The replay counts each affected error once per case and flow, even when several
retry paths visit it. Each observation consumes one independently authored
literal label in that case. The flow ID, error ID, sorted component members,
ordered closed witness, lost destinations and classifications, and
`model_inferred` evidence level must all match. The test checks each witness
edge against user retries in the head and repeats the comparison with reversed
input order.

All 11 tests passed. The five complete cases yielded **5 true positives, 0 false
positives and 0 misses**. Precision was 5/(5+0) = 1 and recall was 5/(5+0) = 1.
The incomplete flow was checked separately and excluded from both measures.

On `last-exit-lost` alone, deliberately labelling the longer loop in place of
`declined → review → declined` produced 0 true positives, 1 false positive and
1 miss (precision 0, recall 0). Duplicating the observation against the original
label produced 1 true positive, 1 false positive and 0 misses (precision 0.5,
recall 1).

These numbers measure only the offline comparator on the supplied graphs.
The evidence ceiling is `model_inferred`. Actual user outcomes and JourneyWise
agent quality remain unmeasured. External evaluation, the owner's per-agent
floor decision and any manifest or prompt regression gate remain outside this
replay.
