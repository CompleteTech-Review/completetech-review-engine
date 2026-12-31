# Dictionary enum expansion corpus v1

The four fictional schema pairs in
`fixtures/evaluation/dictionary-enum-corpus-v1/corpus.json` exercise
`compareModelMapEnumExpansion` directly with inline nested dictionary schemas.
The cases include two independently labeled additions under separate parent
paths whose leaf is named `labels`, full removal of a string enum constraint,
reordered alternatives, narrowing, an unrelated property change, and an
unsupported sibling that makes the whole comparison inconclusive. Unique
sentinel strings in enum values verify that diagnostics serialize paths and
counts without disclosing enum contents.

From the repository root, run the offline replay with one worker:

```sh
pnpm --filter @ctr/evidence exec vitest run test/dictionary-enum-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

Expected diagnostics are authored in the fixture independently of the
comparator and matched one to one, including the exact structured paths and
`addedCount`. The three complete cases yield 3 true positives, 0 extras and 0
misses: local precision 1 and recall 1. The unsupported sibling is reported
separately as one inconclusive case. Swapping one expected path while keeping
the total diagnostic count unchanged scores 1 true positive, 1 extra and 1
miss: precision 0.5 and recall 0.5.

These are local measurements on four fictional inputs for this narrow
comparator. They are not external evaluation results, quality floors, release
thresholds or broad schema compatibility claims. The replay makes no provider
calls, generates no examples and performs no schema resolution. Production
code and external evaluations are outside this corpus task.
