# Migration column collation corpus v1

`fixtures/evaluation/migration-collation-corpus-v1/corpus.json` is a fictional,
offline corpus for `compareMigrationColumnCollations`. Its five fixed revision IDs
cover a seeded inherited-default change across multiple columns, an explicit
override, an identically named table in another schema, a corrected revision
preserving inherited behavior, an independent clean revision with an explicit
change, unresolved defaults, and harmless inventory reordering. Inputs are
normalized inventories; the corpus does not parse migrations or run a database.

The replay in `packages/evidence/test/migration-collation-corpus.test.ts` checks
the exact case IDs and independently matches each diagnostic one to one. A known
change label includes its fully scoped column coordinate and both effective
collation names and origins. Unresolved outcomes have a separate label set and
do not enter the precision or recall score. Diagnostic source coordinates are
checked against independent labels. The test perturbs a known collation label and
confirms that the matcher rejects it.

For the four conclusive cases, the local result is **precision 1.00** and
**recall 1.00** (four true positives, zero false positives, zero false
negatives). The unresolved-default case is separately unscored; it contains two
unknown outcomes and neither is counted as a known change. Reordered inventories
and the corrected inherited behavior produce no known changes.

Replay with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/migration-collation-corpus.test.ts --maxWorkers=1
```

These figures measure only this small authored fixture against the deterministic
comparison helper. They do not establish semantic equivalence between collation
names or actual database behavior. Setting a quality floor or CI regression
policy remains an owner decision.
