# ScaleArchitect Pods metric index corpus v1

`fixtures/evaluation/pods-metric-index-corpus-v1/corpus.json` contains fictional HPA manifests and expected labels authored from the manifest inputs independently of `assessHpaPodsMetricTargets`. The baseline interleaves Pods entries with Resource and ContainerResource entries and covers a missing name, wrong target type, missing quantity, zero and negative values, valid fractional decimal and milli quantities, and unsupported exponent syntax. A second head moves the same negative `backlog` metric from metric index 7 to index 2 while retaining its identity. The corrected revision gives that metric a positive quantity and expects no diagnostics.

Each expected defect label records its original `spec.metrics` index, changed file, manifest line, diagnostic code, and a short reason. The replay matches observations one to one by case, file, line, metric index, and code. Resource and ContainerResource entries contribute no Pods observations. Unsupported syntax stays distinct from quantities whose nonpositive value is proven by the supported decimal/milli parser.

Run locally from the repository root:

```sh
pnpm --filter @ctr/review exec vitest run test/pods-metric-index-corpus.test.ts --maxWorkers=1
```

The replay measures 12 true positives, 0 false positives, and 0 misses: precision is 12/12 = 1 and recall is 12/12 = 1. The test changes a location label and observes one false positive plus one miss; its duplicate-observation check also counts the extra observation as a false positive. These are deterministic corpus scores, not a real-world quality estimate or floor.

The corpus exercises the existing offline assessor only. It does not validate YAML parsing, all Kubernetes quantity syntax, runtime metric availability, or cluster scaling behavior, and it does not run a specialist model or external evaluation corpus. Quality floors and CI policy remain unchanged; any broader evaluation and floor decision stays with the evaluation owners.
