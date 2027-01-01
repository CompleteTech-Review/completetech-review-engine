# Rendered Job stalls evaluation corpus

`rendered-job-stalls-corpus-v1` replays fictional normalized `batch/v1` Job
records through the unchanged `checkHelmJobCompletionTargets` helper. The seeded
cases move workers between two fixed completion targets: one Job changes from two
workers to zero while the other changes from zero to two, keeping total
parallelism at two. Additional seeded cases check namespace identity and exact
template/document attribution. Clean controls cover positive parallelism, zero
completions, explicit suspension, missing effective counts and an unsupported
completion mode. An incomplete render produces no observations or positives.

The replay hand-labels every complete observation by status and reason. Only
`stalled` observations with reason `zero-parallelism` are positive labels;
suspension, zero completion targets, uncertain configurations and render
incompleteness are not positives. Findings are matched one to one using the case
ID and the complete observation, including namespace, template path, document
index, status and reason. The seeded corpus scores 4 true positives, 0 false
positives and 0 misses: precision is 4/(4+0) = 1.00 and recall is 4/(4+0) =
1.00. The test perturbs one expected document index and verifies the score falls
to 3 true positives, 1 false positive and 1 miss (precision and recall 0.75).

Run locally with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/rendered-job-stalls-corpus.test.ts --maxWorkers=1
```

This measures only these synthetic local cases using caller-normalized inputs.
It does not measure external datasets, set an InfraSentry quality floor, or add a
CI regression gate. Any externally sourced floor or gate remains an owner and
project decision.
