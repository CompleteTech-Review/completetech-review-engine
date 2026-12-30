# ModelGuard output tuple shape corpus v1

This synthetic corpus measures `compareModelOutputTupleSchemas` on offline schema pairs. Its independently authored expected labels cover reordered primitive tuple positions, a removed position inside a nested tuple, newly constrained trailing positions, and matching diagnostic kinds at the same index in sibling tuples. Equivalent schemas and relaxed trailing constraints are clean controls. Unresolved references, an ambiguous dialect, and an incomplete tuple are checked separately as inconclusive. Every supported observation is matched one to one by case ID, diagnostic kind, and the full property and tuple index path. Prompt text and example output content are absent; evidence remains `model_inferred`.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/output-tuple-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The seven supported expected observations match exactly: 7 true positives, 0 extras and 0 misses, for precision 7 / 7 = 1 and recall 7 / 7 = 1. A deliberately changed sibling property path yields 1 true positive, 1 extra and 1 miss, with precision and recall both 0.5. The three inconclusive cases are not included in the supported score.

The scope is the bounded comparator over synthetic decoded schemas only. This does not measure schema extraction, model output quality, runtime validation, live models, production ModelGuard behavior, or real review outcomes. It sets no release threshold; any threshold decision remains with the project owner.
