# ArchGuard runtime cycle promotion corpus v1

`fixtures/evaluation/runtime-cycle-promotion-corpus-v1/corpus.json` contains
synthetic base and head import inventories for `analyzeImportRuntimeCyclePromotions`.
The expected components, promoted edges and source locations were labeled by hand
before replay.

## Paired graphs

Four cases keep the same directed ring from cart to stock to quote and back to
cart. Only value imports count toward runtime reachability.

- `both-edges-promoted` changes two type-only edges to value imports. Both
  belong to the new runtime component.
- `one-edge-still-type-only` changes just the first edge. The ring remains
  open at runtime.
- `mixed-edge-survives` converts one of two parallel value imports to a type
  import. The surviving value import keeps the cycle existing.
- `mixed-edge-in-new-cycle` keeps that mixed pair in both snapshots. Only
  the stock-to-quote edge earns a promotion.

Four more cases test attribution and clean outcomes.

- `independent-components` has two new components and one existing cycle.
  Each new component owns one promotion. The one-way value import between
  them belongs to neither, and the reverse connection is type-only.
- `repeated-head-locations` expects one promoted edge with four distinct
  head sites, including a type reference. Duplicate coordinates collapse,
  while different columns on the same line survive.
- `removed-cycle` loses its last value import in one direction. The head
  has no runtime cycle.
- `fresh-value-edge` completes a new cycle without a prior type import.
  The component has no promoted edges.

## Offline results

The suite pins the version and unique case IDs. It matches each component once
by case, status, sorted members and full list of promoted edges. It also scores
each promotion separately by owning case, status, component, directed endpoints
and sorted file, line and optional column coordinates. Each witness must close
within its component using only directed head value edges. Reversing both module
and reference lists preserves the entire result, including witnesses. The suite
checks that the adapter leaves its inputs unchanged.

Across eight scored pairs, precision is matches divided by observations and
recall is matches divided by expected labels.

| Unit           | Matches | Extras | Misses |  Precision |     Recall |
| -------------- | ------: | -----: | -----: | ---------: | ---------: |
| Components     |       8 |      0 |      0 | 8/8 = 1.00 | 8/8 = 1.00 |
| Promoted edges |       6 |      0 |      0 | 6/6 = 1.00 | 6/6 = 1.00 |

In a separate control, assigning one of the two promotions in
`independent-components` to the wrong component yields one match, one miss
and one extra (precision and recall 0.50). Duplicating one observation in place
of the other produces the same counts.

One additional case, `unresolved-head-import`, lacks a target module in the
head inventory. The adapter rejects it with
`invalid import runtime cycle promotion input`. This unavailable evidence is
excluded from both metrics.

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/runtime-cycle-promotion-corpus.test.ts --maxWorkers=1
```

The [adapter](../architecture/import-runtime-cycle-promotion.md) uses
caller-supplied usage kinds and coordinates with a `static_tool` evidence
ceiling. These measurements cover only the synthetic inventories. They do not
verify extraction, live execution or model quality. External datasets, quality
floors and CI gates remain unchanged.
