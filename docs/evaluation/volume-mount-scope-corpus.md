# Helm volume mount scope corpus v1

The seven fictional cases in
`fixtures/evaluation/volume-mount-scope-corpus-v1/corpus.json` replay
`validateHelmVolumeReferences` directly on normalized documents; no Helm process or
cluster is involved. The cases cover a dangling ordinary mount despite a same-named
volume in a sibling Pod, a dangling CronJob init-container mount, a StatefulSet
claim template exclusion, a restored declaration, a duplicate inventory alongside
an independent confirmed miss, a malformed inventory, and an incomplete render.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/volume-mount-scope-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The Vitest test requires the exact seven case IDs and checks every finding and
diagnostic against independently authored labels using one-to-one full-object
matching. Finding identity includes chart name and version, render revision,
template path, document index, resource identity, container group and index,
container name when present, mount name, and mount path when present. The corpus
includes multiple templates and the replay reverses their order to check that
observations remain stable without starting Helm. A deliberately wrong workload
label is required to score as one extra and one miss.

Only labeled dangling-mount findings from available cases contribute to the
reported rates. The replay measured three true positives, zero extras and zero
misses: precision 1 and recall 1. Two cases are unavailable for miss scoring: a
malformed volume inventory suppresses a definite miss for its workload, and an
incomplete render cannot establish misses. Their conservative diagnostics are
still checked against labels. The StatefulSet generated claim is checked as an
exclusion diagnostic, and the restored declaration is a clean case.

This is a seven-case synthetic measurement of the validator's documented input
subset, not a specialist or model quality estimate, production floor, external
evaluation result, or CI gate. It makes no claim about Helm rendering, unresolved
references, admission changes, or workload behavior beyond these labels.
