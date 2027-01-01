# Sequence owner changes corpus v1

This local synthetic corpus evaluates the internal
`compareMigrationSequenceOwnership` entry point against hand-labeled, versioned PR
snapshots. It covers explicit ownership removal, transfers across columns, tables
and schemas, same-named sequences in separate schemas, retained owners, and unknown
head ownership. Each expected diagnostic records its sequence identity, previous
owner, current ownership, and source. The unknown observation is labeled
`sequence-ownership-inconclusive`; it is not counted as a confirmed removal.

Run from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/sequence-owner-changes-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The focused run matched all 6 expected diagnostics: 6 true positives, 0 false
positives and 0 misses, for precision 1.00 and recall 1.00. Scores are computed
within each PR before aggregation. Injecting a duplicate prediction and dropping a
true result changes the score to 5 true positives, 1 false positive and 1 miss,
with precision and recall both 0.83. The clean retained-owner PR has no expected
diagnostics, so its precision and recall are undefined.

The corpus uses the local AccessFirst baseline corpus as an example of a versioned
fixture, explicit case inventory, exact output assertions, and a duplicate/drop
scoring check. This sequence corpus measures only exact output from supplied
normalized ownership metadata on a small synthetic set. It does not parse SQL,
inspect live databases, validate metadata extraction or provenance, establish
real-world defect rates, or set an owner-approved score floor. External corpora,
production behavior and owner-set floors remain unchanged.
