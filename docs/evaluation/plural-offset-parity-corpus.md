# ICU plural offset and exact selector replay

`packages/evidence/test/fixtures/evaluation/plural-offset-parity-corpus-v1/corpus.json` contains five synthetic translated message revisions with expected labels written independently of either comparator. The replay invokes `compareIcuPluralOffsets` and `compareIcuExactSelectors`. Labels match by locale, message ID, branch path, argument, occurrence and diagnostic kind; exact selector labels also include the selector. Matching consumes each observation at most once. A changed offset under the nested `other` branch is isolated from the outer `=0` branch even though both plural arguments reuse the name `count`.

The cases cover exact selector coverage staying constant while an offset changes, an exact selector disappearing with its offset unchanged, nested repeated names and reordered branches, explicit versus implicit zero, and unavailable parsing. The explicit/implicit zero revision is a clean control. The stable exact-selector observation in the offset-change case is also clean for the exact-selector comparison. Unavailable parser output is counted separately from clean controls and excluded from precision and recall.

Measured over supported diagnostics, the offset comparison has 2 true positives, 0 false positives and 0 misses: precision is 2/2 = 1 and recall is 2/2 = 1. The exact-selector comparison has 1 true positive, 0 false positives and 0 misses: precision is 1/1 = 1 and recall is 1/1 = 1. Combined, that is 3/3 precision and 3/3 recall. The unavailable case produces one `syntax-unavailable` observation from each helper (2 total), kept outside those denominators. Perturbing the nested offset label to the wrong `count` branch yields 0 true positives, 1 false positive and 1 miss (precision 0/1, recall 0/1), showing that an observation under one branch cannot satisfy another branch's label.

Run the focused replay from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/plural-offset-parity-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

This is synthetic offline evidence at the helpers' `static_tool` ceiling. It does not establish translation correctness, parser completeness, LocaleGuard/model quality, real-world prevalence, or a quality floor. It does not modify production code, the companion evaluation repository, or CI gates; those remain outside this replay.
