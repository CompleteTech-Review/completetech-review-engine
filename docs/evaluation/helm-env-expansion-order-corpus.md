# InfraSentry Helm environment expansion order corpus v1

<!-- ctr-key: CTR-E15-F16-T06 -->

[Eight synthetic render pairs](../../fixtures/evaluation/helm-env-expansion-order-corpus-v1/corpus.json)
exercise [`findHelmContainerEnvOrderRegressions`](../architecture/helm-container-env-order.md).
Run the offline replay from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/helm-env-expansion-order-corpus.test.ts --maxWorkers=1
```

## What changed in each pair

| Case               | Expected outcome                                                                                                                                                                                                                   |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ordinary-twins`   | In `Deployment/queue` with namespace omitted, only ordinary container `writer` moves `TAG` ahead of `ZONE`. Its ordinary peer `mirror`, init namesake and explicit `default` counterpart stay in order.                            |
| `init-twin`        | In namespace `default`, only init container `writer` breaks the same dependency.                                                                                                                                                   |
| `multiple-sources` | In `StatefulSet/index` in `batch`, `worker` moves `TARGET` ahead of `POD` and `SHARD`. Two uses of `$(POD)` share one `valueFrom` source. `$$$(SHARD)` expands once and `$$(SHARD)` stays literal. `ROOT` still precedes `TARGET`. |
| `safe-reorder`     | All three sources change position but still precede `TARGET`.                                                                                                                                                                      |
| `escaped-dollars`  | Both `$$(ZONE)` and `$$$$(ZONE)` stay literal across the swap.                                                                                                                                                                     |
| `baseline-gaps`    | `REGION` was missing and is now declared too late. `LATE` was already out of order and `ABSENT` remains undeclared. None was previously resolved.                                                                                  |

Two further pairs are **unsupported**. `shell-expansions` uses `$ZONE` and
`${ZONE}`. `malformed-expansions` uses `$(ZONE:alt)` and an unclosed `$(ZONE`.
The suite checks that the helper ignores them and excludes both pairs from the
clean count and both metric denominators.

## Local measurement

The unit is one newly broken consumer–source dependency. The suite matches
predictions one to one against independently recorded labels within each pair.
It compares API version (from the reported template and document), workload kind
and name, namespace including omission, container scope and name, consumer and
source names, source kind, both sets of indices, use count, location and evidence
level. Duplicate predictions consume a label only once.

Across three seeded pairs, two clean pairs and one baseline control, the helper
returned four predictions for four labels. All four matched, with zero extras
and zero misses. **Precision** was TP / (TP + FP) = 4 / (4 + 0) = 1.00.
**Recall** was TP / (TP + FN) = 4 / (4 + 0) = 1.00.

In a separate check, changing only the predicted container from `writer` to
`mirror` with identical variables yields zero matches, one extra and one miss.
Precision and recall both fall to 0/1 for that pair. Changing only the scope or
only the namespace has the same effect.

These results cover only the decoded fixtures and the static helper. The replay
does no Helm rendering, cluster lookup or model inference. It leaves external
evaluations, agent quality floors and release gates unchanged.
