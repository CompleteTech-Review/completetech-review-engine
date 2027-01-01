# TestPilot hunk boundary invariance corpus

The versioned synthetic fixture at
[`fixtures/evaluation/hunk-boundary-invariance-corpus-v1/corpus.json`](../../fixtures/evaluation/hunk-boundary-invariance-corpus-v1/corpus.json)
contains one seeded and one clean case. Each labelled edit is replayed as one
contiguous parent hunk and as two nonoverlapping child hunks split between lines
12 and 13, at the test handoff. The fixture includes an uncovered middle line in
the seeded case, tests covering both child sides, matching coordinates in two
different files, and covered lines outside the changed edits. Those outside lines
are excluded from attribution.

The replay calls `buildTestpilotHunkAttribution` directly and leaves its source
unchanged. Stored hand labels independently specify each parent's and each child's
test roster and covered and changed line counts. The test checks each result
against those labels, reconciles child counts and the union of child test rosters
with the parent, and matches `(case, path, edit, test)` observations one to one.
It also rejects an overlapping partition in a separate assertion and perturbs an
expected test label to verify that scoring reports one extra and one miss.

Run from the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run test/hunk-boundary-invariance-corpus.test.ts --maxWorkers=1
```

The two cases produce 17 expected and 17 predicted distinct case/path/edit/test
associations: 17 true positives, 0 extras, and 0 misses. Precision is
`17 / (17 + 0) = 1.00`; recall is `17 / (17 + 0) = 1.00`. The perturbed-label
check produces 16 true positives, 1 extra, and 1 miss. Denominators count
associations, not lines or hunks. Changed and covered line totals are separately
reconciled across parent and child presentations.

These measurements cover only the authored synthetic cases and the local
deterministic helper. They do not measure external datasets, establish quality
floors, or modify CI gates.
