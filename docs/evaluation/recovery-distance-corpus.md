# JourneyWise recovery distance corpus v1

[The synthetic fixture](../../fixtures/evaluation/recovery-distance-corpus-v1/corpus.json)
models three PRs for [recovery step growth](../architecture/journey-recovery-step-growth.md).
Each revision maps the checkout and renewal flows to a set of recovery edges.
Both flows use the same state names and the same `retry-payment` goal ending at
`retry`. Each row below gives the hand-labeled minimum user actions before and
after the change.

| PR                      | Checkout timeout | Checkout offline | Renewal timeout | Renewal offline |
| ----------------------- | ---------------- | ---------------- | --------------- | --------------- |
| `required-confirmation` | 1 → 2            | 2 → 3            | 1 → 1           | 2 → 2           |
| `shortcut-kept`         | 1 → 1            | 2 → 2            | 1 → 1           | 2 → 2           |
| `shortcut-restored`     | 2 → 1            | 3 → 2            | 1 → 1           | 2 → 2           |

A timeout enters the automatic checking loop for free. An offline user takes
one action to reconnect first. From `ready`, the shortcut retries in one action.
The card and wallet branches each take two actions, one to select the method
and one to confirm. Only the first PR removes the shortcut in checkout.
The repair starts from that PR's head and restores the shortcut alongside both
branches.

## Local replay

From the repository root with Node 24 and dependencies installed, run

```sh
pnpm --filter @ctr/evidence exec vitest run test/recovery-distance-corpus.test.ts --maxWorkers=1
```

The test checks every label independently of `compareJourneyRecoveryStepGrowth`.
It enumerates simple paths in both revisions and counts only user edges.
Removing a cycle cannot increase the cost. Each reported witness must match
a complete path from the error to the declared target in its own head flow,
including every edge kind. The test recounts its actions, checks the delta and
reverses input order to check that ties yield the same witness.

Only strict increases count as positives. Within each PR the scorer consumes
labels once, matching flow, error, goal, target and both distances exactly.
The local replay recorded 2 true positives, 0 false positives and 0 misses.
Precision was 2/2 (1.00) and recall was 2/2 (1.00). Neither clean PR produced
findings, and no goal became unreachable. Changing one label's identity or
either distance produces one extra finding and one miss in the scorer test.

These results cover only normalized synthetic graphs. They do not measure
extraction, real user behavior or end-to-end JourneyWise quality. External
corpus publication, an owner-approved evaluation floor and a release gate
remain open under #498.
