# Helm DaemonSet node eligibility corpus v1

`fixtures/evaluation/helm-daemonset-node-eligibility-v1/corpus.json` replays a small offline corpus through `compareHelmDaemonSetNodeEligibility`. Both rendered workload snapshots use one explicit caller-supplied inventory of synthetic node IDs and labels. The comparison evaluates equality `nodeSelector` constraints and reports lost and gained node IDs with workload and template provenance, plus selector keys newly absent from the inventory.

The replay has one seeded selector-value defect, one clean empty-selector case, and one incomplete case. Exact labeled workload comparisons score precision **1.00** and recall **1.00** (two true positives, zero false positives, zero false negatives). The incomplete case is unknown and excluded from those denominators. These figures describe only this authored fixture and selector matcher.

Replay with one worker:

```bash
pnpm --filter @ctr/evidence exec vitest run test/helm-daemonset-node-eligibility.test.ts --maxWorkers=1
```

Evidence is `static_tool`, with scope explicitly labeled selector matching only. Missing or incomplete node labels and unsupported placement constraints make a comparison inconclusive. This does not predict scheduling or account for taints, tolerations, affinity, resources, DaemonSet controller behavior, cluster state, or other constraints. No cluster calls or Helm execution occur. The fixture does not establish accuracy against live clusters or charts.
