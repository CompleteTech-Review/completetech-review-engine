# Partition boundary shifts corpus v1

`fixtures/evaluation/partition-boundary-shifts-v1/corpus.json` is a local
versioned corpus of six synthetic PRs evaluating
`compareMigrationPartitionRouting` in
`packages/evidence/src/migration-partition-routing.ts` through its existing
internal entry point. The cases follow the structure of the AccessFirst baseline
corpus (`fixtures/evaluation/access-first-baseline-v1/corpus.json`).

The cases include:

- `boundary-shift-left` (defect): moves an adjacent boundary left (`10` to `7`)
  between `app.events_p1` and `app.events_p2` while keeping union coverage
  `[0, 20)` constant; expects `partition-reassigned` on `[7, 10)` from
  `app.events_p1` to `app.events_p2`.
- `boundary-shift-right` (defect): moves an adjacent boundary right (`10` to
  `14`) between `app.events_p1` and `app.events_p2` while keeping union coverage
  `[0, 20)` constant; expects `partition-reassigned` on `[10, 14)` from
  `app.events_p2` to `app.events_p1`.
- `two-shifted-boundaries-same-table` (defect): seeds two shifted boundaries in
  `app.events` (`100` to `85` and `200` to `225`) with unsorted source entries
  while keeping union coverage `[0, 300)` constant; expects two
  `partition-reassigned` diagnostics (`[85, 100)` from `app.events_p1` to
  `app.events_p2`, and `[200, 225)` from `app.events_p3` to `app.events_p2`)
  with sorted sources.
- `same-named-children-other-schema-control` (clean): uses the same table name
  (`events`) and child table names (`events_p1`, `events_p2`, `events_p3`) in
  the `archive` schema with unchanged boundaries in a different input order;
  expects zero diagnostics.
- `ordinary-partition-gap` (defect): shrinks `app.orders_p1` from `[0, 10)` to
  `[0, 8)` without expanding `app.orders_p2`; expects `partition-gap` on
  `[8, 10)` with `previousChild` `app.orders_p1`, distinct from
  `partition-reassigned`.
- `clean-reordered-partitions` (clean): reorders identical intervals on
  `app.events`; expects zero diagnostics.

Run from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/partition-boundary-shifts-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The focused run checks the full case inventory, asserts complete expected
provenance/diagnostics/inconclusive output for each PR, verifies constant union
coverage on the boundary-shift cases and changed coverage on the gap case, and
scores exact matches within each PR. Baseline scoring yields 5 true positives,
0 false positives, 0 misses, precision `1.00`, and recall `1.00`. Injecting one
duplicate diagnostic into `boundary-shift-left` yields precision `5/6`
(`0.8333...`) and recall `1.00`. Dropping one true diagnostic from
`two-shifted-boundaries-same-table` yields precision `1.00` and recall `4/5`
(`0.80`).

## Limitations

- This corpus evaluates only caller-normalized half-open integer range
  inventories through the offline helper; it does not parse SQL migrations or
  execute against Postgres.
- Default partitions, overlapping ranges, ambiguous child identities,
  non-surviving child replacements, and incomplete inventories are covered by
  unit tests in `packages/evidence/test/migration-partition-routing.test.ts`
  rather than scored here.
- External evaluation corpora, production code, and owner-set quality floors or
  regression gates remain unchanged. Any floor or CI gate decision remains with
  the project owner.
