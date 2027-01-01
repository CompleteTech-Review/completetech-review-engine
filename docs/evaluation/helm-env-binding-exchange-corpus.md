# InfraSentry Helm environment binding exchange corpus v1

<!-- ctr-key: CTR-E15-F16-T06 -->

A `valueFrom` binding can point to the wrong key even when every reference
resolves. The [five synthetic render pairs](../../fixtures/evaluation/helm-env-binding-exchange-corpus-v1/corpus.json)
exercise [`detectHelmEnvSourceRetargets`](../../packages/evidence/src/helm-env-source-retarget.ts)
with complete, authoritative inventories. Each pair keeps its objects and key
lists unchanged.

Run the [replay](../../packages/evidence/test/helm-env-binding-exchange-corpus.test.ts)
from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/helm-env-binding-exchange-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

## Cases

In `swap-pools`, the `api` container of `Deployment/gateway` in `blue` exchanges
two sources. The declarations also reverse order, so a comparison by position
would see the same sequence of targets. The resulting render starts
`configmap-to-secret`, where only the kind of the `WRITE_POOL` source changes.
The same deployment, container and `READ_POOL` names in `green` keep their
original binding.

| Variable     | pool-1                          | pool-2                          | pool-3                          |
| ------------ | ------------------------------- | ------------------------------- | ------------------------------- |
| `READ_POOL`  | ConfigMap west-cluster / reader | ConfigMap east-cluster / writer | ConfigMap east-cluster / writer |
| `WRITE_POOL` | ConfigMap east-cluster / writer | ConfigMap west-cluster / reader | Secret west-cluster / reader    |

- `clean-container-reorder` reverses the `api` and `worker` containers. Each keeps its own `MODE` binding. The result is clean.
- `duplicate-variable` declares `MODE` twice with different valid keys. The result is `ambiguous-variable`.
- `missing-local-key` points `MODE` at `next`. Only the same-named ConfigMap in `green` has that key. The result is `unresolved-target`.

## Local results

The replay matches each independently written label once within its case.
It compares the full workload identity, container, variable, both bindings
(kind, namespace, name and key), both workload template paths and document
indices, and evidence level. It checks the raw results for value fields and
caller metadata and requires `static_tool` throughout.

The two seeded pairs and the clean reorder produced **3 true positives, 0 extras
and 0 misses**. Local precision was **3/(3+0) = 1.00** and recall was
**3/(3+0) = 1.00**. Both uncertain cases produced zero confirmed changes and
were excluded from scoring and the clean count. Substituting Secret for
ConfigMap in one swap label leaves one match, one miss and one extra. Changing
only the before document index or repeating one observation has the same cost.

These results measure the local detector on normalized metadata only. No Helm
rendering, cluster access or agent run is involved. The external
`completetech-review-evals` corpus, agent quality floors and CI regression
policy remain unchanged.
