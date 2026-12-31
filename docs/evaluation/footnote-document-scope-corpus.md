# Markdown footnote document scope corpus v1

`fixtures/evaluation/footnote-document-scope-corpus-v1/corpus.json` records a fictional document move using fixed occurrence identities and independently authored expected diagnostics. The main case keeps the old definition in the source document, leaves another use there, adds a duplicate local definition and a new unresolved use, and removes a use. Expected results identify the exact destination document, line, occurrence and resolution code. The corrected revision adds a destination definition and expects no diagnostic.

From the repository root with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/footnote-document-scope-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The suite matches full diagnostic identities one to one. In the supported local cases it measures 3 true positives, 0 false positives and 0 misses: precision is 3/3 = 1 and recall is 3/3 = 1. The deliberate wrong occurrence label yields 2 true positives, 1 extra and 1 miss, giving precision 2/3 and recall 2/3. The incomplete extraction emits `incomplete-inventory`; it is reported separately as one unavailable outcome and excluded from those supported precision and recall totals. The removed use emits no result.

Diagnostics are checked for the absence of label text and document prose. This is a small offline comparator evaluation: it does not measure parser extraction, real document prevalence or DocSmith model quality. External evaluation datasets, quality floors and regression gates remain unchanged and open for their owners.
