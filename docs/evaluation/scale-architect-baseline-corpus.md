# ScaleArchitect synthetic baseline corpus v1

The independently labeled fictional cases in `fixtures/evaluation/scale-architect-baseline-v1/corpus.json` exercise parsed multi-manifest changes at distinct heads. One head has inverted bounds next to a healthy HPA, its corrected head has ordinary bounds, and another has two inverted HPAs. Each includes an unrelated Service. Labels are authored from the inputs, not generated from baseline output. Keep case IDs and label meanings stable within this version; use a new version for incompatible changes.

Run locally from the repository root after installing dependencies:

```sh
pnpm --filter @ctr/review exec vitest run test/scale-architect-baseline-corpus.test.ts --maxWorkers=1
```

The test calls `assessHpaBaseline` for each case and matches observations one to one by case, file and code. It scores actionable diagnostics separately from `target-unverified` observations. Unmatched observations are false positives, unmatched labels are misses, and matches are true positives. Precision is TP/(TP+FP) and recall is TP/(TP+misses); an empty denominator is defined as 1. The current labels yield actionable TP 3, FP 0, misses 0, precision 1 and recall 1; target uncertainty yields TP 6, FP 0, misses 0, precision 1 and recall 1. Both categories must have matches, no misses and no false positives. Required case IDs and a nonempty corpus are checked. A deliberately altered label demonstrates that the scorer registers both a miss and a false positive; duplicate observations also count separately.

This is a small deterministic regression corpus, not a representative quality estimate or a model evaluation floor. It covers inverted explicit bounds and target uncertainty, not all HPA diagnostics, YAML parsing, target existence, a live cluster, queues or caches. It does not exercise a specialist model, the companion evaluation repository or production gates. The baseline already reports these bounds errors and target uncertainty; the corpus measures those existing behaviors. A broader corpus, model quality floor and gate require the evaluation owners and their dependencies.
