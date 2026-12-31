# ResilienceGuard retry counter allocation corpus v1

The [13 synthetic policies](../../fixtures/evaluation/retry-counter-allocation-corpus-v1/corpus.json)
exercise the existing [independent counter assessor](../architecture/retry-error-budget-allocation.md),
`assessRetryErrorBudgetAllocation`. Each operation starts once. Each retryable
error can then use its entire allowance. This makes the combined attempt bound
one plus the sum of those allowances.

Each pair keeps the declared limit and the largest counter fixed. Checking only
the largest counter would miss both excesses.

| Case                    | Retryable allowances | Attempt limit | Combined bound | Result         |
| ----------------------- | -------------------- | ------------- | -------------- | -------------- |
| `exact-fit`             | 3, 1                 | 5             | 5              | Within budget  |
| `one-excess-retry`      | 3, 2                 | 5             | 6              | Exceeds by one |
| `terminal-zero`         | 2, 1, 1              | 6             | 5              | Within budget  |
| `three-counters-exceed` | 2, 2, 2              | 6             | 7              | Exceeds by one |

Both policies in the second pair also have a terminal class with zero retries.
Two more policies fit exactly. Zero retries across two counters leave just the
shared initial attempt. At the other extreme, the initial attempt brings the
total to `Number.MAX_SAFE_INTEGER`.

Seven policies are inconclusive. A terminal class with retries, an enforced
global clamp and unsupported resets each produce a distinct diagnostic. Two
`unknown` diagnostics cover unconfirmed counter independence and an unconfirmed
shared initial attempt. Two `unsafe-arithmetic` diagnostics cover exceeding the
safe integer range when adding the initial attempt or summing retries. All
seven retain the declared limit and report null bounds.

## Replay and measured results

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/retry-counter-allocation-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The replay compares each result with a hand-written literal label in both
counter orders. It checks status, attempt and retry bounds, diagnostic codes,
source coordinates, evidence level and validator version. The scorer matches
each diagnostic once by case ID, status, code, repository, revision, path, line
and evidence metadata. Only `exceeds-budget` with `combined-bound-exceeds-limit`
counts as confirmed excess. The four within-budget cases emitted no diagnostics.

| Diagnostic group | True positives | False positives | Misses | Precision | Recall |
| ---------------- | -------------- | --------------- | ------ | --------- | ------ |
| Confirmed excess | 2              | 0               | 0      | 1         | 1      |
| Inconclusive     | 7              | 0               | 0      | 1         | 1      |

Precision is the fraction of observations matched. Recall is the fraction of
labels matched. In isolation, moving the expected source line of
`one-excess-retry` by one yielded 0 matches, 1 false positive and 1 miss, so
both rates fell to 0. Repeating the original observation against one correct
label yielded precision 0.5 and recall 1.

These measurements apply only to the local static assessment of normalized
inputs. Runtime behavior, external evaluation, the per-agent quality floor
and the regression gate remain outside this replay.
