# Migration foreign key delete block corpus v1

`fixtures/evaluation/migration-foreign-key-delete-block-v1/corpus.json` is a fictional offline replay for `compareMigrationForeignKeyDeleteBlocks`. The comparison requires complete before and after inventories in the same caller-selected schema scope and explicit root tables. It normalizes foreign key identity by schema-qualified endpoints and paired columns, ignoring constraint names and declaration order.

Only retained `CASCADE` edges present in both inventories form the existing delete path. For each root, breadth-first traversal chooses a deterministic shortest cascade chain. The comparator reports a newly added `NO ACTION` or `RESTRICT` reference when its target is on that retained path and its source is outside the after inventory's cascade closure. A reference whose action changed from `CASCADE` is also new restrictive behavior. Findings say deletion may be rejected when matching rows exist; no row contents are inferred and no migration is executed. Source coordinates come from caller supplied foreign key evidence and the maximum evidence level is `static_tool`.

The fixture includes a basic defect, a diamond and cycle, self references, a restrictive edge sourced inside the closure, a normalized constraint rename, an unrelated root, and separately labeled incomplete inventory and unknown action cases. The Vitest replay compares exact root, shortest chain, reference identity/action and source coordinates. The local command is:

```bash
pnpm --filter @ctr/evidence exec vitest run test/migration-foreign-key-delete-block.test.ts --maxWorkers=1
```

The fixture currently records exact witness precision and recall of 1.00 on its determinate cases; unknown cases are excluded from both denominators. This is a small authored offline corpus, not evidence about parsed SQL, database contents, deferred constraints, engine-specific behavior, or production review quality. The helper supports only immediate `CASCADE`, `NO ACTION`, and `RESTRICT` delete actions. External evaluation work, release floors, runtime exports, and owner decisions are outside this change.
