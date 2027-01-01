# DataGuard foreign key support index corpus v1

This offline evaluation replays fictional, normalized inventories through
[`compareMigrationForeignKeyIndexCoverage`](../architecture/migration-foreign-key-index-coverage.md).
From the repository root with Node 24 and dependencies installed, run

```sh
pnpm --filter @ctr/evidence exec vitest run test/foreign-key-support-index-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

## Inputs and labels

The [fixture](../../fixtures/evaluation/foreign-key-support-index-corpus-v1/corpus.json)
keeps two composite foreign keys on each of `sales.orders` and `archive.orders`.
Both use `tenant_id`. One also needs `customer_id` and the other needs `store_id`.
The two schemas reuse constraint and index names. One schema retains all its
indexes while the other changes.

The fixture groups all 15 nonempty ordered subsets of those three columns by
which key they support. The replay pairs each layout with every other layout
and itself. It varies the after index in two independent ways. Trailing keys
are absent or contain `created_at` and `status` in either order. Included
columns are absent or contain the unused foreign key columns plus `note` and
`amount` in forward or reverse order. This gives 15 × 15 × 3 × 3 = 2,025 pairs.

The fixture's transition table records each lost constraint and its previous
supporting index names. An empty object explicitly labels a clean control,
including a key that lacked support in both inventories. Five more pairs use
a shared three-index baseline. They cover dropping redundant support, renaming
and reordering both replacements, losing both customer indexes, moving all
foreign key columns to INCLUDE, and losing only the archive store index.

Before invoking the helper, the test independently finds indexes on the same
schema and table whose first two key columns form the foreign key's column
set. For example, `(customer_id, tenant_id, store_id)` supports only the
customer key. A loss requires at least one supporting index before and zero
after. The test checks these calculations against the stored labels.

## Local results

The replay scored **2,030 comparisons**. The 795 regressions yielded 796 losses
because the INCLUDE-only replacement loses support for both keys. The other
1,235 comparisons were clean. Three uncertain replacements (partial, expression
and unverified) and one incomplete inventory had their own exact diagnostics
checked separately. All four were excluded from scoring.

| True positives | Extras | Misses |      Precision |         Recall |
| -------------: | -----: | -----: | -------------: | -------------: |
|            796 |      0 |      0 | 796/796 = 1.00 | 796/796 = 1.00 |

Each diagnostic matches one label within its comparison. The replay checks the
code, schema, table, constraint, ordered columns, sorted before and after support
lists, sorted source paths and lines, diagnostic order and provenance
(`1.0.0`, `static_tool`). Assigning one loss to the other schema or omitting one
previous supporting index produces one miss and one extra. A duplicate label
produces one miss.

These figures describe only this synthetic helper evaluation. The replay uses
no live services and measures neither query performance nor end-to-end DataGuard
quality. External evaluations, owner-defined floors and CI gates remain unchanged.
