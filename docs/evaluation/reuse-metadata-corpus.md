# REUSE metadata coverage corpus v1

[`fixtures/evaluation/reuse-metadata-corpus-v1/corpus.json`](../../fixtures/evaluation/reuse-metadata-corpus-v1/corpus.json)
contains independently labeled synthetic inventories for license-only,
copyright-only, fully annotated, unannotated, complete-but-unobserved, and
incomplete-but-unobserved files. Two paths share the basename `index.ts` in
different directories. A separate case supplies invalid provenance.

The `@ctr/evidence` Vitest suite runs `evaluateReuseFileCoverage` for each case.
It compares actual observations one to one by full path and missing metadata
category, so a file missing both declarations contributes two distinct labels.
Missing observations under complete coverage count as both metadata categories
missing; an unobserved file under incomplete coverage and invalid provenance are
reported as unavailable. The corpus is limited to metadata coverage and makes no
legal judgments.

The focused run recorded 6 true positives, 0 false positives, and 0 misses:
precision is `6/6 = 1` and recall is `6/6 = 1`. Two cases were unavailable and
excluded from those metrics. An intentionally changed path label produces 5 true
positives, 1 false positive, and 1 miss (precision and recall `5/6`), confirming
that both path and category participate in matching.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/reuse-file-coverage.test.ts --maxWorkers=1
```

These are synthetic offline comparison results. They do not establish legal
compliance, quality floors, REUSE tool execution, or external repository coverage.
