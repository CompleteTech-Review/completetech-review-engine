# License grouping evaluation corpus v1

The versioned synthetic corpus at
[`fixtures/evaluation/license-grouping-corpus-v1/corpus.json`](../../fixtures/evaluation/license-grouping-corpus-v1/corpus.json)
replays `compareSpdxExpressionGroupings` against changes where each matched
component keeps the same license and exception identifier inventory. Its explicit
synthetic catalogs are part of the fixture. The cases cover regrouping across `AND`
and `OR`, moving a `WITH` exception to another license, equivalent redundant
parentheses, and two versions with the same component name.

The labels are hand-authored structural-change labels on exact `(name, version)`
identities. The replay checks the parsed normalized expression evidence and the
comparator's canonical before/after evidence independently. Malformed syntax and an
identifier absent from the supplied catalog are in `excluded`; they are checked as
inconclusive and never enter the measured negative set. This corpus measures
structural change only and makes no legal compatibility decision.

## Local replay

Run from the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run test/license-grouping-corpus.test.ts --maxWorkers=1
```

The local replay passed: 3 tests, 6 scored identities, 4 affected and 2 unaffected.
Exact one-to-one scoring produced 4 true positives, 0 false positives and 0 false
negatives (precision 1.00, recall 1.00). Adding the deliberately wrong
`versioned-shared-name@9.9.9` label as a prediction produced 4 true positives and 1
false positive (precision 0.80, recall 1.00). The malformed and unresolved cases
were inconclusive and excluded from those counts.

These results apply only to this small synthetic corpus and the local replay. They
do not establish an external-corpus result, a threshold, or a release gate.
