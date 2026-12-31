# Negative alert coverage corpus v1

The six synthetic PRs in
[`corpus.json`](../../fixtures/evaluation/negative-alert-coverage-corpus-v1/corpus.json)
replay `comparePrometheusAlertTestPolarity` against recorded observations. Each
PR keeps its rules and resolved labels fixed across `base` and `head`. The
fixture supplies independent labels for comparison status, alert identity,
coverage status and the removed, remaining and failed case IDs.

In `rules/api.yml`, the primary `HighLatency` alert loses its last passing
`no_alert` case, `fast-request`, while `slow-request` still passes its firing
check. The canary group renames `quiet` to `quiet-renamed` and retains coverage.
The repaired head restores `fast-request` against the same base. Another clean
PR removes one of two passing negatives for `HighErrors`.

In the second defect, `api-idle` still runs but fails. The same group and
alert in `rules/worker.yml` retain a passing check alongside a failed one.
Only failures that previously passed as negatives appear in `retainedFailed`.

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/negative-alert-coverage-corpus.test.ts --maxWorkers=1
```

The scorer matches only `lost` alerts one to one by rule file, group and alert
within each PR. Assigning the primary loss to its canary namesake changes one
prediction while the labels stay fixed.

| Replay                | True positives | False positives | Misses | Precision | Recall |
| --------------------- | -------------: | --------------: | -----: | --------: | -----: |
| Recorded observations |              2 |               0 |      0 |      1.00 |   1.00 |
| Loss moved to canary  |              1 |               1 |      1 |      0.50 |   0.50 |

The test checks five `retained` alerts separately. Unavailable head observations
produce one `unavailable` alert with no inferred removals. Unavailable base
observations make the entire comparison `unavailable` with no alert rows.
Neither counts as a loss or a clean PR.

The evidence ceiling is `static_tool`. This offline replay runs no promtool,
PromQL, model or external service. It measures only these synthetic cases.
It sets no SignalWatch quality floor or release gate.
