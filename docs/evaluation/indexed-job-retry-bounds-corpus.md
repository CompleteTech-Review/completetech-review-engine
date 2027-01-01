# Indexed Job retry bounds corpus v1

The [InfraSentry fixture](../../fixtures/evaluation/indexed-job-retry-bounds-corpus-v1/corpus.json)
replays synthetic, normalized `batch/v1` Jobs through
[`reviewHelmJobIndexBudget`](../architecture/helm-job-index-budget.md).
Run the local evaluation from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/indexed-job-retry-bounds-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

## Matrix

Each complete revision contains 12 documents with `completionMode: Indexed` and
`restartPolicy: Never`. The test covers all 96 combinations below. It replays
each manifest twice, changing only the caller-supplied capabilities.

| Input                  | Values                             |
| ---------------------- | ---------------------------------- |
| `completions`          | omitted, 0, 3, 4                   |
| `backoffLimitPerIndex` | omitted, 0, 2                      |
| `maxFailedIndexes`     | omitted, 0, 3, 4                   |
| Profile                | both fields enabled, both disabled |

A declared limit requires a per-index retry setting. Zero satisfies that
prerequisite. Each declared field needs an explicit completion count.
For example, `retry-zero-limit-four` exceeds three completions and is valid at
four. With both fields disabled, each declaration also produces its own
`unsupported-capability-profile` finding. The excess at three still counts.

The complete `omitted` revision establishes that the count was absent. In the
`partial` export the count column was lost, so the original declarations are
unknown. The test runs the helper on that export but excludes both replays
(24 Job observations) from the scores and clean controls. Completeness comes
from the fixture. The helper cannot infer it.

## Local results

| Profile  | Scored Jobs | Clean controls | Bound or prerequisite findings | Unsupported fields |
| -------- | ----------: | -------------: | -----------------------------: | -----------------: |
| Enabled  |          48 |             22 |                             38 |                  0 |
| Disabled |          48 |              4 |                             38 |                 68 |

The fixture records expected Job bounds and source indexes independently of
the inputs. Each complete revision labels every Job under each profile with
diagnostic codes and fields via the fixture dictionary. Empty lists mark clean
controls. The test checks chart name and version, render revision, projected
bounds and the `static_tool` ceiling. It matches findings one to one by revision,
profile, API version, kind, namespace, name, template path, document index, code,
field and evidence level. Any finding on a clean control counts as an extra.

The replay matched 144 findings with zero extras and zero misses. Local
precision was 144/(144+0) = **1.00** and recall was 144/(144+0) = **1.00**.
Relabeling the unsupported retry field as the already labeled failed-index
field in document 7 of revision `four` leaves 143 matches, one miss and one
extra. Both rates fall to 143/144.

These measurements cover only this helper and synthetic corpus. The replay
does not invoke Helm, query a cluster or measure live agent performance.
The companion evaluation dataset, quality floors and CI policy remain unchanged.
