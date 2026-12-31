# Migration table rename corpus v1

`migration-table-rename-corpus-v1` is a fictional offline evaluation fixture for
`compareMigrationTables`. It covers identically named tables across schemas and
a cross-schema move, a simultaneous two-table swap, a genuine drop beside an
explicitly mapped rename of a zero-column table, an exact-case corrected
mapping, a case-only identity distinction, and a complete empty head inventory.
The corrected-mapping case also
records the loss expected when its rename entry is removed. Source path and line
coordinates are checked against every reported diagnostic.

Expected table identities were authored in the fixture independently from the
observed comparator results. The replay matches `(schema, table)` identities
one to one, preserving case. Across four expected losses, the local replay
records 4 true positives, 0 false positives, and 0 false negatives: precision
1.00 and recall 1.00. Separate invalid inputs require incomplete before and
after inventories to fail, and require a rename target colliding with an
unrenamed table to fail. The test also scores a deliberately wrong label and a
duplicate observation, each of which changes the metrics.

Run the evaluation from the repository root with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/migration-table-rename-corpus.test.ts --maxWorkers=1
```

This is a small authored fixture for deterministic static comparison. It does
not establish real migration inventory completeness, validate SQL or source
attribution against executed migrations, or measure live agent quality. It sets
no quality floor and makes no CI policy change.
