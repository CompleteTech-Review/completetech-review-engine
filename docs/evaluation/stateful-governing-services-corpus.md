# StatefulSet governing Services corpus v1

Run the local replay from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/stateful-governing-services-corpus.test.ts --maxWorkers=1
```

The six synthetic cases in
`fixtures/evaluation/stateful-governing-services-corpus-v1/corpus.json` carry
hand-authored link labels and diagnostic codes. The test uses each case ID as
the render revision for `checkHelmStatefulServiceLinks`.

Both seeded renders have a StatefulSet named `ledger` in each of `blue` and
`green`. Both reference a chart-owned Service named `peers`. In `missing-blue`,
only green has the Service, and its explicit cluster IP makes it non-headless.
In `missing-green`, the namespaces exchange places. The Service in blue cannot
satisfy the reference in green.

Three complete controls have no scored defects. An external reference yields
`outside-inventory`, unknown ownership yields `unconfirmed-ownership`, and each
StatefulSet resolves its own headless Service when both declare `clusterIP: None`.
The incomplete render yields `inconclusive`, no links and `render-unavailable`.
It is excluded from clean cases and both scores.

## Local results

All 11 tests passed. The scorer matches each complete render's links one to one
by case ID and full label. This includes status, namespace, StatefulSet name and
source, Service name, ownership and matched Service sources and cluster IPs.
Each source includes the template path and document index. A missing target has
no matched source.

| Link status                   | True positives | False positives | Misses | Precision | Recall |
| ----------------------------- | -------------: | --------------: | -----: | --------: | -----: |
| `missing-chart-owned-service` |              2 |               0 |      0 |      1.00 |   1.00 |
| `non-headless-service`        |              2 |               0 |      0 |      1.00 |   1.00 |

Changing the expected workload namespace for the missing link and the matched
Service document index for the non-headless link in one case gave each class
one true positive, one false positive and one miss. Precision and recall both
fell to 0.50. A duplicate prediction also counted as a false positive.

These measurements cover only the supplied normalized renders. The helper's
`static_tool` evidence establishes no runtime availability, DNS resolution or
readiness. The replay runs offline and leaves external evaluations, quality
thresholds and CI gates unchanged.
