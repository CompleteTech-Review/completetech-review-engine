# InfraSentry Helm pod DNS transition corpus v1

The [fixture](../../fixtures/evaluation/pod-dns-transition-corpus-v1/corpus.json)
pairs synthetic normalized renders for
[`compareHelmPodDnsPolicies`](../architecture/helm-pod-dns-policy-fit.md).
A regression means a retained workload newly combines host networking with
effective `ClusterFirst`, which falls back to node DNS. A clean label means no
new fallback. A workload that already had the fallback can therefore be clean.

## Effective transitions

Each state gives `hostNetwork` and `dnsPolicy`. Omitted fields default to
`false` and `ClusterFirst` respectively. The independent finding and clean
labels also record which fields were omitted on each side.

| Workload                                 | Before                                | After                         | Label         |
| ---------------------------------------- | ------------------------------------- | ----------------------------- | ------------- |
| Blue api (both fields initially omitted) | false, ClusterFirst                   | true, ClusterFirst (omitted)  | Regression    |
| Ops agent (explicit policy)              | false, ClusterFirst                   | true, ClusterFirst            | Regression    |
| Green api                                | false, ClusterFirst                   | true, ClusterFirstWithHostNet | Clean         |
| Cache and db                             | true, ClusterFirstWithHostNet or None | true, ClusterFirst (omitted)  | 2 regressions |
| Queue                                    | true, Default                         | true, ClusterFirst            | Regression    |
| Blue api after repair                    | true, ClusterFirst                    | true, ClusterFirstWithHostNet | Clean         |
| Ops agent after repair                   | true, ClusterFirst                    | false, ClusterFirst           | Clean         |
| Green api during repair                  | true, ClusterFirstWithHostNet         | true, ClusterFirstWithHostNet | Clean         |
| Legacy, implicit and explicit            | true, ClusterFirst                    | true, ClusterFirst            | 3 clean       |
| Node and custom                          | false, ClusterFirst                   | true, Default or None         | 2 clean       |
| Isolated                                 | false, Default                        | false, ClusterFirst           | Clean         |

The repair starts from the same `switched` render that introduced both
regressions. The two `Deployment/api` workloads exchange document indices
when they move from `templates/api.yaml` to `templates/gateways.yaml`.
Only the blue deployment regresses. Reversing template and document arrays
on either side must preserve the full result, including both source locations.

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/pod-dns-transition-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

Vitest matches each finding once within its render pair. It checks the code,
namespace, kind, name, both paths and document indices, effective states,
default flags, message and `static_tool` evidence. It also checks both render
inventories against all labels so a missing workload cannot pass as clean.

Four scored pairs yielded **5 true positives, 0 extras and 0 misses** across
15 transitions, including 10 clean controls. Precision was 5/(5+0) = **1.00**
and recall was 5/(5+0) = **1.00**. Assigning green's document index to blue's
expected finding in the switch pair left one match, one miss and one extra.
Changing only the DNS default flag gave the same result. A duplicate finding
counted as an extra.

Three pairs were unscored. The incomplete head and failed base produced
`render-unavailable`. The duplicate base identity produced `ambiguous-workload`
despite a complete render. All three had no findings and contributed neither
clean controls nor precision or recall counts.

This local replay measures only the static helper on these synthetic inputs.
It runs no Helm or cluster services and establishes no runtime DNS outcome.
It leaves production behavior, the external evaluation dataset, agent quality
floors and CI gates unchanged.
