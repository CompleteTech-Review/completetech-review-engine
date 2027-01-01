# DataGuard index key collations corpus v1

The [fixture](../../fixtures/evaluation/index-key-collations-corpus-v1/corpus.json)
contains eight synthetic before-and-after inventories with hand-written labels.
The [Vitest replay](../../packages/evidence/test/index-key-collations-corpus.test.ts)
calls [`compareMigrationIndexCollationDrift`](../architecture/migration-index-collation-drift.md)
on each pair. Run it from the repository root with Node 24 and pnpm.

```sh
pnpm --filter @ctr/evidence exec vitest run test/index-key-collations-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

## What counts as a change

Each `index-key-collation-changed` finding must match one unused label in the
same case. The comparison checks schema, table, index name (including the new
name on rename), zero-based key position, column, both collation names and
origins, and sorted source coordinates. The replay also checks the full list of
diagnostics and static provenance for every case.

- **Three seeded cases** yield four changed keys. On `directory.people.by_name`,
  `family_name` and `given_name` exchange `sv-SE-x-icu` and `C` at positions
  0 and 2. The columns stay in order and the collation multiset still contains
  two copies of `C`. A second case changes the default-derived value at position
  1 after a non-text key while a same-named index in another schema stays
  unchanged. A renamed index has one known change alongside an unresolved key.
- **Three clean cases** cover explicit overrides that preserve column and
  default values, changed metadata on a non-text key, and a table column change.
  The column comparator confirms that `catalog.books.title` changes collation
  while the index override stays at `C`. Table-level changes never enter the score.
- **Two inconclusive cases** cover missing collation values and reordered
  columns. The replay checks all four inconclusive diagnostics, including the
  unresolved key in the renamed index. These contribute neither confirmed
  changes nor clean passes.

## Local results

All 14 tests passed. Four true positives, zero false positives and zero false
negatives give **precision 4/4 = 1.00** and **recall 4/4 = 1.00**. On the swap
alone, moving one label to position 1 leaves one match, one extra and one miss,
so both metrics fall to 0.50. Duplicating an observation instead gives precision
2/3 and recall 2/2.

These results apply only to the local normalized inputs. The replay runs
offline without SQL execution or live database checks. External evaluation,
the DataGuard quality floor and regression policy remain unchanged.
