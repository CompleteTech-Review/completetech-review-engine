# Retry terminal class translation replay

`fixtures/evaluation/retry-terminal-class-translation-v1/corpus.json` is a synthetic offline replay with independently authored clean and defect labels. The clean case keeps a terminal classification stable; the defect changes an explicit service mapping so a terminal origin arrives at a retryable client code. The Vitest replay matches exact diagnostics, origin, evidence level, and ordered source witness. This fixture currently scores 1 true positive, 0 false positives, and 0 false negatives (precision 1, recall 1).

Run from the repository root:

```sh
pnpm --filter @ctr/evidence exec vitest run test/retry-terminal-class-translation.test.ts --maxWorkers=1
```

The comparison consumes caller-normalized revision records and an explicit ordered layer list. It cannot establish that mappings are executed in production, infer missing mappings, or measure live model quality. The corpus is deliberately small and does not establish an external evaluation result or release floor; expanding the corpus and setting any floor remain owner decisions.
