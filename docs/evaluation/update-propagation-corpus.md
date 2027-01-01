# DataGuard update propagation corpus v1

`fixtures/evaluation/update-propagation-corpus-v1/corpus.json` contains six
versioned synthetic before/after foreign key schema pairs for
`findMigrationUpdateCascadePaths`. Indirect `ON UPDATE CASCADE` column
reachability labels are recorded independently in the fixture rather than
generated from comparator output.

Cases cover:

- `crossed-composite-cascade` (defect): composite foreign keys whose column
  positions cross, verifying `root.first_id -> mid.b_id -> leaf.y_id` and
  `root.second_id -> mid.a_id -> leaf.x_id` (2 indirect pairs).
- `diamond-update-paths` (defect): multiple update paths with both a 3-hop
  branch and two competing 2-hop branches listed in non-sorted constraint order
  (3 indirect pairs; shortest witness selects `fk_branch_a_account` then
  `fk_ledger_branch_a`).
- `cyclic-update-cascade` (defect): a 3-table cycle verifying termination and
  exclusion of self-reachability and direct 1-hop edges (3 indirect pairs).
- `table-level-unrelated-columns` (clean): two cascading foreign keys sharing a
  table on unrelated columns (0 indirect pairs).
- `redundant-path-already-reachable` (clean): a new alternate path to a target
  column already reachable in `before` (0 indirect pairs).
- `repaired-cascade-chain` (clean): changing an intermediate foreign key from
  `ON UPDATE CASCADE` to `ON UPDATE RESTRICT` to sever propagation (0 indirect
  pairs).

From the repository root with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/update-propagation-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The test runs completely offline with no database execution or external service
calls. Each newly reachable `(code, source, target)` column pair is matched once
against its independent label. Every selected shortest witness is checked to
start at `source`, end at `target`, match the labeled minimum hop count, avoid
revisiting columns, and follow actual positional foreign key column mappings
with `onUpdate === 'CASCADE'`. Reversing `before.foreignKeys` and
`after.foreignKeys` must yield identical results and witnesses. A mutation check
verifies that altering one expected target column produces one miss and one
extra.

Local corpus score: 6 cases (3 defect, 3 clean), 8 true positives, 0 extras,
0 misses (precision 1, recall 1).

These counts describe only the six synthetic schema pairs and the static graph
comparator contract. They do not establish database runtime behavior, broader
DataGuard quality, a quality threshold, or a release floor. External
evaluations and release policy remain unchanged.
