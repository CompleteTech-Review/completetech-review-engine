# Helm resource field reference corpus v1

`fixtures/evaluation/pod-resource-reference-corpus-v1/corpus.json` contains five fictional normalized render cases for the existing `validateHelmResourceFieldReferences` validator. The cases cover missing explicit targets from ordinary and init containers in one pod, an ambiguous name repeated across those groups, a valid cross-container lookup, an omitted self reference, a decoy container in another workload, nested CronJob templates, an incomplete render, and malformed container inventory. Independent finding labels include render revision, template path, document index, workload identity, declaring container group and index, declaring container name, environment variable, target name, and finding code.

The Vitest replay performs no Helm invocation and does not resolve resource values. Complete-render cases contain four expected findings: 4 true positives, 0 false positives, and 0 misses. Local precision is 4/(4+0) = 1.00 and recall is 4/(4+0) = 1.00. The valid cross-container lookup and omitted self reference produce no findings. A malformed inventory produces a `malformed-pod-spec` diagnostic and does not count as a missing-container finding. The incomplete render produces a `render-incomplete` diagnostic and is kept outside the precision and recall denominators. A separate scorer check exchanges two expected document indices and yields 0 true positives, 2 false positives, and 2 misses.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/pod-resource-reference-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

These are local measurements on a small synthetic corpus, not representative agent quality, production prevalence, a quality floor, or a CI gate. No Helm rendering or actual Kubernetes resource-value evaluation is included.
