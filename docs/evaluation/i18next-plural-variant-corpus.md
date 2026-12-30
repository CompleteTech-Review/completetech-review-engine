# i18next plural variant corpus v1

The eight fictional inputs in
`fixtures/evaluation/i18next-plural-variant-corpus-v1/corpus.json` replay the
actual `checkI18nextPluralCoverage` helper with caller supplied category tables.
They cover a missing required suffix, an extra suffix outside the supplied
category set, a loss scoped to one nested namespace and its corrected head, two
complete languages with different plural inventories, missing locale data, and
an object valued required suffix. Expected diagnostics were authored explicitly
in the fixture and do not depend on installed ICU data.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/i18next-plural-variant-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay requires the exact eight unique case IDs and matches every full
diagnostic identity one to one, including code, file, base path, suffix,
category, and reason when present. A mutated expected suffix identity scores as
one extra and one miss. In the local corpus there are six complete comparisons:
two true positive diagnostics, zero extras and zero misses (precision 1, recall
1). The other two comparisons are inconclusive: one has no category data for
its target locale, and one uses an unsupported object valued suffix. They are
counted separately and never treated as clean comparisons.

These counts describe only the eight synthetic inputs and the documented
category sets in this corpus. They are not a specialist or model quality
estimate, an evaluation floor, or a release gate. External evaluation data,
production code, thresholds and release policy are unchanged.
