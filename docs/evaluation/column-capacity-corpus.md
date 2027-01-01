# DataGuard column capacity corpus v1

`fixtures/evaluation/column-capacity-corpus-v1/corpus.json` is a small synthetic,
offline corpus for `compareMigrationColumnCapacity`. Its stable cases cover a
narrowing in one schema alongside growth of the same table and column in another,
a repaired final migration, equal bounds, a changed length unit, an unknown bound
and an incomplete inventory. Expected labels are literal fixture data written
independently of the comparator output.

Run the local replay with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/column-capacity-corpus.test.ts
```

Reduction labels are matched one to one by schema, table, column, previous and
new limit, family, unit and migration source. The replay separately checks
incomparable and unknown diagnostics, so neither can be counted as a reduction.
It checks incomplete inventories as errors. The synthetic reduction score is
**precision 1.00** and **recall 1.00** (one true positive, no extras or misses).
A test deliberately changes the expected previous limit and verifies it becomes
one miss and one extra (precision 0.00, recall 0.00).

This score describes only these authored inputs and the offline comparison helper.
It does not measure SQL parsing, database behavior, live DataGuard reviews, or the
external `completetech-review-evals` dataset. It is not a per-agent quality floor
or a release threshold; setting those remains an owner decision. No SQL is run and
no database is accessed.
