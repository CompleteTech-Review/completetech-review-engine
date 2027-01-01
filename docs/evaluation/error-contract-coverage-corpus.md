# OpenAPI error contract coverage corpus v1

The synthetic corpus in
`packages/evidence/test/fixtures/evaluation/error-contract-coverage-corpus-v1/corpus.json`
replays `compareOpenApiOperationIds` and `compareOpenApiErrorResponseLoss` directly.
Expected labels are authored in the fixture independently from detector output.
Cases cover operation IDs swapped between two methods, an exact error response
removed while `default` remains, loss of the last applicable fallback, an unrelated
successful response edit, restored declarations, and a response reference whose
meaning is unavailable to the offline helper.

The swap case requires error observations to retain their original path and method.
Matching includes diagnostic kind and applicable status as well, so observations
cannot move between methods when operation IDs exchange values. Each observation is
matched one to one within its case. The deliberate method-label perturbation yields
2 true positives, 2 extras and 2 misses across four expected observations: precision
is `2/4 = 0.5`, and recall is `2/4 = 0.5`.

## Measured replay

Across complete cases, the operation ID helper has 2 true positives, 0 extras and
0 misses. Precision is `2/2 = 1` and recall is `2/2 = 1`. The error response helper
has 7 true positives, 0 extras and 0 misses. Precision is `7/7 = 1` and recall is
`7/7 = 1`. Precision denominators are TP + extras; recall denominators are TP +
misses. The unrelated-success-edit and restored-declarations cases are two clean
controls. One unsupported response-reference comparison is unavailable and excluded
from the error response score.

Run the replay from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/error-contract-coverage-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

These counts measure only behavior on this small synthetic corpus. They do not
measure model or specialist quality, API runtime behavior, live OpenAPI resolution,
or a production quality floor. The evidence ceiling remains `static_tool`; no
companion repository, model floor, or CI gate is evaluated or changed.
