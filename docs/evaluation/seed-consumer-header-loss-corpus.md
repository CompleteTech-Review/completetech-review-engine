# dbt seed consumer header loss corpus v1

The offline replay runs `compareDbtSeedHeaderContracts` (1.0.0) on fictional
snapshots in `fixtures/evaluation/seed-consumer-header-loss-corpus-v1/corpus.json`.

- After `seed.rail.stops` renames `zone` to `fare_zone`, the departures model uses
  the new column. Only the fares model still reads the old rail column, now at
  `models/rail/marts/fares.sql` line 17. The ferry model reads its own `stops` seed.
- Removing `zone` from `seed.ferry.stops` breaks both routes and docks. The rail
  model still has a valid reference.
- Updating both rail consumers together produces no diagnostics. Reordering the
  headers while preserving both references also produces none.

Each observation consumes one matching label within its case. The code, full
model and seed IDs, column, model path and line after the edit, and
`model_inferred` evidence must all match. The four scored cases yielded **3 true
positives, 0 extras and 0 misses**. Precision was 3/(3+0) = 1.00 and recall was 3/(3+0) = 1.00.
Changing only the expected seed ID to `seed.ferry.stops` in the partial rename
gave 0 matches, 1 extra and 1 miss for that case.

The comparator rejected a fifth input with an unbound seed ID. It counts toward
neither metric. These results cover only normalized headers and explicit
references. The replay runs no SQL, dbt or DataSteward agent and sets no
quality floor or release gate.

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/seed-consumer-header-loss-corpus.test.ts --maxWorkers=1 --reporter=verbose
```
