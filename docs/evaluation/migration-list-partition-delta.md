# Migration LIST partition delta v1

`compareMigrationListPartitionDelta` compares complete caller-normalized inventories for one unchanged parent and one typed partition key. It keeps explicit scalar values, SQL `NULL`, and default routing separate. A text value equal to `null` remains distinct from SQL `NULL`. Reassignment and lost coverage are emitted per exact witness, with sorted `MigrationSource` locations and `static_tool` attribution.

Replay the local synthetic corpus from the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run test/migration-list-partition-delta.test.ts --maxWorkers=1
```

The corpus has five defect cases, one clean case, and one incomplete inventory kept outside scoring. Exact witness scoring yielded 6 true positives, 0 false positives, and 0 false negatives: precision `6/6 = 1.00`, recall `6/6 = 1.00`. The incomplete case remains separately labeled unknown. Tests also cover list order, conflicting child membership, SQL NULL versus text `null`, and default routing.

This is a small authored offline fixture, not an external evaluation, release floor, or evidence of SQL parsing or execution. Inputs must already be normalized to the same SQL type; the comparison makes no implicit cast or collation assumptions. Default routing can only be compared for values present explicitly in either inventory; it cannot enumerate the open-ended set caught by a default partition. No external eval, release floor, or runtime export was changed.
