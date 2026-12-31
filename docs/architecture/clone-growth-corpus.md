# CleanCode clone growth corpus v1

`fixtures/evaluation/clone-growth-corpus-v1/corpus.json` is a versioned synthetic
replay corpus for `compareCloneBlockGrowth`. Run it with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/clone-growth-corpus.test.ts
```

The cases cover two stable occurrences between the same files (including reversed
head endpoints), a line shift from insertion, equal shrinkage, growth attributed
to only one changed endpoint, and first appearances and removals kept out of the
growth labels. Each comparable case independently labels the occurrence status,
inclusive endpoint lengths and head paths and changed-file attribution.

The replay requires exact occurrence and status labels with one-to-one matching.
The five comparable labels score 5 true positives, 0 false positives and 0 misses:
precision 1.0 and recall 1.0. A deliberately wrong status label scores 4 true
positives, 1 false positive and 1 miss: precision 0.8 and recall 0.8. Detector
settings mismatch and incomplete detector output are incomparable and produce no
observations or earned labels.

These are synthetic helper-level results. They do not establish CleanCode model
quality or production detector coverage. External corpora, quality thresholds,
release gates and owner decisions remain open.
