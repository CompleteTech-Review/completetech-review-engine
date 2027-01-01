# ICU rich text branch nesting replay v1

The local fixture `fixtures/evaluation/icu-rich-text-branch-nesting-v1/corpus.json`
contains independently labeled normalized observations and exact witness labels. It
covers unchanged tag counts with changed nesting, neutral tags, repeated occurrences,
selector branches, clean siblings and mutually exclusive branches, a preexisting
violation, and unavailable source parsing. Replay the fixture from the repository root:

```sh
pnpm --filter @ctr/evidence exec vitest run test/icu-rich-text-branch-nesting.test.ts --maxWorkers=1 --reporter=verbose
```

The test matches complete diagnostics one to one. Four seeded witnesses yield 4 true
positives, 0 false positives, and 0 misses: precision is 4/4 = 1.00 and recall is
4/4 = 1.00. Clean cases yield no diagnostics. The unavailable observation is one
unknown and is excluded from both denominators. Duplicate witness labels remain
separate occurrences.

This small synthetic replay evaluates only normalized observations and caller-supplied
ancestor/descendant constraints. It does not render HTML, define universal tag policy,
invoke application formatters, or establish real-world LocaleGuard quality. The
observations and formatter constraints are caller supplied; their authority and
correctness remain unproven. External evaluations, release floors, runtime exports,
and live integration remain open for their owners.
