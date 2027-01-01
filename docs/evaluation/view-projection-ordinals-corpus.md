# DataGuard view projection ordinals corpus v1

The [local corpus](../../fixtures/evaluation/view-projection-ordinals-corpus-v1/corpus.json)
exercises [`compareMigrationViewOutputOrder`](../architecture/migration-view-output-order.md)
with synthetic public view projections. The checker uses explicit ordinals, so gaps
are valid and the order of entries in an input array has no significance.

## Expected results

Each `shifted-outputs` label names one retained view. The earliest position is the
smallest **before** ordinal among displaced outputs. Names follow that same order.

| Case                        | View                   | First position | Displaced outputs                           |
| --------------------------- | ---------------------- | -------------- | ------------------------------------------- |
| Same outputs across schemas | `public.contact_card`  | 3              | `first_name`, `email`                       |
| Same outputs across schemas | `archive.contact_card` | 1              | `last_name`, `first_name`, `email`, `phone` |
| Leading insertion           | `public.contact_card`  | 1              | `last_name`, `first_name`, `email`          |

Both schemas retain all four names and types. In `public`, `first_name` moves from
3 to 2 and `email` from 4 to 5. In `archive`, every ordinal increases by one.
The separate insertion puts a new `contact_id` first. Only retained names count.

Four complete comparisons expect no shift diagnostic.

- The cyclic permutation moves `last_name`, `first_name` and `email` from positions
  1, 2 and 3 to 3, 1 and 2. The retained outputs change relative order.
- Removing `first_name` at position 2 pulls `email` and `phone` left from 3 and 4.
  The [output delta checker](../architecture/migration-view-output-delta.md) covers
  pure reorders and removals. A missing shift diagnostic does not establish
  that either change is safe.
- Appending `phone` preserves all previous ordinals.
- The unchanged control reverses the input array while preserving every ordinal.

Two further cases mark a projection incomplete, once before and once after, while
both inventories remain complete. Each must throw `incomplete projection`. The
replay excludes both from clean results and scoring.

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/view-projection-ordinals-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The [replay](../../packages/evidence/test/view-projection-ordinals-corpus.test.ts)
matches each hand-written label once within its case by code, schema, view,
earliest position, ordered displaced names and exact source coordinates. Both
views must carry all three input references sorted by path and numeric line.
The replay also checks validator version `1.0.0` and the `static_tool` evidence ceiling.

The six complete cases produced **3 true positives, 0 extras and 0 misses**.
Local precision was **3/3 = 1.00** and recall was **3/3 = 1.00**. Substituting
the other schema in one label left one match, one miss and one extra in the
two-view case. The same penalty applied to a changed position, reversed or
truncated names, incorrect sources and a duplicate label.

This replay measures one offline checker on caller-supplied projections. It cannot
establish live SQL behavior or overall DataGuard quality. The external evaluation
repository and regression policy are unchanged. Setting a per-agent quality floor
remains an owner decision.
