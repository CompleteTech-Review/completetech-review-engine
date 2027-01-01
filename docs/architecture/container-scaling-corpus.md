# HPA container scaling corpus v1

The independently labeled synthetic cases in
[`container-scaling-corpus-v1/corpus.json`](../../fixtures/evaluation/container-scaling-corpus-v1/corpus.json)
replay `assessHpaContainerTargets` on already parsed `autoscaling/v2` manifests.
They cover multiple containers and metric types in one workload, a renamed
sidecar, a CPU request that exists only on a sibling container, a missing memory
request, equal workload names in different namespaces, incomplete and duplicate
inventories, and a wrong-head inventory rejection. The expected labels identify
the exact file, diagnostic, resource metric and container when those fields apply.

Replay the corpus with:

```bash
pnpm --filter @ctr/review exec vitest run test/container-scaling-corpus.test.ts --maxWorkers=1
```

The replay matches expected labels to observations one to one using case, file,
code, container and resource. The complete scored set produced 6 true positives,
0 false positives and 0 misses: precision is 6/6 = 1 and recall is 6/6 = 1. The
wrong-head inventory is checked for rejection outside the scored set. A
perturbed resource label produces 5 true positives, 1 false positive and 1 miss,
showing that label drift is counted on both sides. All returned observations
retain `model_inferred` evidence.

These results measure only this small, synthetic offline replay of the existing
assessment helper. They do not simulate Kubernetes or establish runtime scaling,
model quality, external corpus coverage or a quality threshold. External corpora,
thresholds and release gates remain open for their respective evaluation owners.
