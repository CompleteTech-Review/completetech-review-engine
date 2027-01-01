# InfraSentry Helm startup probe budget corpus v1

The [eight synthetic render pairs](../../fixtures/evaluation/helm-startup-probe-budget-corpus-v1/corpus.json)
exercise [`compareHelmProbeTimingBudgets`](../../packages/evidence/src/helm-probe-timing-budget.ts)
offline. Run the focused replay from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/helm-startup-probe-budget-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

## What changed in each render

For each retained container, the [comparator](../architecture/helm-probe-timing-budget.md)
multiplies `failureThreshold` by `periodSeconds` on each side and subtracts the
old allowance from the new one. It records `initialDelaySeconds` separately.

The first case swaps thresholds 7 and 2 between `api` and `sidecar` in
`Deployment/checkout` in the `shop` namespace. Both use a 10 s period.
The total stays at 90 s, hiding a 50 s reduction for `api`. The template path,
document index and container order also change. The next two cases start
from this same render.

| Case                  | Change                                                           | Expected result                                |
| --------------------- | ---------------------------------------------------------------- | ---------------------------------------------- |
| `threshold-exchange`  | `api` drops from 70 to 20 s and `sidecar` rises from 20 to 70 s. | Only `api` gets a finding (−50 s).             |
| `shorter-period`      | `sidecar` changes from 7 × 10 to 7 × 5.                          | Only `sidecar` gets a finding (−35 s).         |
| `compensated-period`  | `sidecar` changes from 7 × 10 to 14 × 5.                         | Its allowance stays at 70 s.                   |
| `readiness-only`      | Readiness changes from 6 × 10 to 1 × 1.                          | The startup allowance stays at 30 s.           |
| `probe-removed`       | The container remains but loses its startup probe.               | The new side is absent. No delta is available. |
| `unresolved-defaults` | The new period and the sibling’s old threshold are missing.      | Both comparisons identify the missing fields.  |
| `malformed-fields`    | Zero threshold, string period and a negative initial delay.      | Both comparisons identify the invalid fields.  |
| `incomplete-render`   | The incomplete head shows an apparent drop from 60 to 30 s.      | Only a `render-unavailable` diagnostic.        |

## Measured results

The focused run passed 16 tests. The two seeded cases and two clean controls
contain seven measurable container pairs with two reductions, one increase and
four unchanged allowances. Five unavailable pairs and one incomplete render
stay outside the clean counts and both score denominators.

The test matches each observation and finding to one independent literal label
in its case. It checks workload identity, container, both source locations,
timing fields, statuses, exact decimal allowances and signed delta. The reduced
observations and the `startup-probe-allowance-reduced` findings each scored
**2 true positives, 0 false positives and 0 false negatives**. Precision was
2/(2+0) = **1.00** and recall was 2/(2+0) = **1.00**.

Two separate checks deliberately mislabel the exchange. One assigns the finding
to `sidecar`. The other swaps the old timing factors while preserving 70 s.
Each produces one match, one extra and one miss, with precision and recall of
**0.50**. Repeating a finding also counts as an extra.

These `static_tool` results describe nominal configuration allowances only.
The replay runs without Helm or a cluster and cannot establish restart times,
startup failures or production agent quality. It leaves production code,
external evaluations, quality floors and CI gates unchanged.
