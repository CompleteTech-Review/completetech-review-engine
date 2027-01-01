# DataGuard partial index filter changes corpus v1

The [fictional corpus](../../fixtures/evaluation/partial-index-filter-changes-corpus-v1/corpus.json)
stores normalized inventories by revision. Each comparison names two revisions
and supplies its own migration coordinates and independently authored labels.
The [Vitest replay](../../packages/evidence/test/partial-index-filter-changes-corpus.test.ts)
calls [`compareMigrationPartialIndexPredicates`](../architecture/migration-partial-index-predicate.md)
directly with each pair of inventories.

## What changed

The tracked index is `orders_reference` on `sales.orders`. Its sibling
`orders_by_customer` keeps the `open` filter throughout. The identically named
`orders_reference` on `archive.orders` keeps the `fulfilled` filter.

| Revisions         | Predicate                       | Unique       | Expected diagnostic     |
| ----------------- | ------------------------------- | ------------ | ----------------------- |
| r0 → r1           | unrestricted → open             | true → true  | `index-filter-added`    |
| r1 → r2           | open → awaiting-payment         | true → false | `index-filter-replaced` |
| r2 → r3           | awaiting-payment → unrestricted | false → true | `index-filter-removed`  |
| r0 → r3           | unrestricted → unrestricted     | true → true  | none                    |
| r1 → r1-reordered | open → open                     | true → true  | none                    |

The removal matters when comparing r2 with r3. The direct round trip compares
r0 with the restored r3, so none of the intermediate edits survive. The other
clean control reverses declaration order while preserving normalized predicate
identities. Both controls have explicit empty diagnostic labels.

## Local results

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/partial-index-filter-changes-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay checks the entire result, including `static_tool` provenance and
validator version `1.0.0`. It matches diagnostics one to one within each
comparison by code, schema, table, index name, both uniqueness flags, applicable
predicate IDs and the sorted source paths and line numbers. A duplicate counts
as an extra. Changing only the replacement label's schema to `archive` gives
zero matches, one miss and one extra.

Across five scored comparisons the helper produced three true positives, zero
extras and zero misses. **Precision was 3/(3+0) = 1.00 and recall was
3/(3+0) = 1.00.** Two additional cases have exact diagnostic checks and stay
outside both denominators. The unknown predicate yields
`partial-index-inconclusive` with reason `missing-predicate-metadata`. The
incomplete head inventory yields `partial-index-inventory-incomplete` even
though the visible entry suggests an addition. Neither counts as clean.

These figures cover only this synthetic offline replay. It reads no live
database, parses no SQL and makes no claim about uniqueness violations or
agent performance. External evaluations, quality floors and CI gates remain
unchanged.
