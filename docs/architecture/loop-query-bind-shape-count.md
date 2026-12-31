# Loop query bind shape count

`compareLoopQueryBindShapeCounts` is an internal `@ctr/evidence` module that
compares how many distinct statement bind parameter counts a repeated batched
query produces across two caller-normalized revisions. It follows the same
input limits, `functionIdentity` / `siteIdentity` binding rules, provenance
model, and `model_inferred` evidence level as
[loop query payload batches](loop-query-payload-batches.md).

## Input assumptions

- Both snapshots declare `complete` and list caller-normalized sites with
  stable `functionIdentity`, `siteIdentity`, `functionName`, `file`, `line`,
  `multiplicity`, and an explicit caller-owned `queryTemplateIdentity`.
- Each site declares `bindingMode` (`'expanded-list'`, `'fixed-array'`, or
  `'unknown'`), `fixedBindCount` (non-negative safe integer or `null`),
  `perKeyBindWidth` (non-negative safe integer or `null`; must be `>= 1` when
  set on `'expanded-list'`), and `batchSizes` (list of non-negative safe
  integer key counts, or `null` when unknown).
- Inventories are limited to 10,000 sites and each site's `batchSizes` list is
  limited to 100,000 entries. Duplicate function/site identities, contradictory
  function names for a single `functionIdentity`, invalid paths or text,
  invalid counts, and unsafe integer totals or parameter products are rejected.

## Shape counting and diagnostics

For complete inventories, matched `repeated` sites with the same
`queryTemplateIdentity` and the same resolved `bindingMode` are evaluated:

- **Skipped empty batches**: entries equal to `0` are excluded from executed
  calls and distinct statement shapes, and counted in `skippedEmptyBatches`.
- **Expanded lists (`'expanded-list'`)**: each non-empty batch produces
  `bindCount = fixedBindCount + batchSize * perKeyBindWidth`.
- **Fixed-shape arrays (`'fixed-array'`)**: each non-empty batch keeps the
  constant shape `bindCount = fixedBindCount`, regardless of batch size or
  `perKeyBindWidth`.
- **Deterministic output**: site comparisons are processed in sorted site-key
  order, and each location's `shapes` histogram (`{ bindCount, executions }`)
  is sorted ascending by `bindCount`.
- **Increased distinct shapes**: when both revisions have the same `totalKeys`
  workload and `after.distinctShapeCount > before.distinctShapeCount` (even if
  `executedCalls` is unchanged), the comparator emits
  `bind-shape-count-increased` with both histograms and `additionalShapes`.

Overflow-safe arithmetic prevents `Number.MAX_SAFE_INTEGER` wraparound when
summing keys or multiplying `batchSize * perKeyBindWidth`. Every result and
diagnostic is labeled `model_inferred`.

## Unsupported cases

This comparator intentionally does not handle the following cases and either
skips them or returns `status: 'inconclusive'` with
`[{ code: 'inconclusive', evidenceLevel: 'model_inferred' }]`:

- **Incomplete snapshots or unknown inputs**: `complete: false`, `null`
  `batchSizes`, `null` `fixedBindCount`, `bindingMode: 'unknown'`, or `null`
  `perKeyBindWidth` in `'expanded-list'` mode.
- **Cross-mode comparisons**: comparing `'fixed-array'` on one revision against
  `'expanded-list'` on the other returns `inconclusive`.
- **Mismatched workload totals**: when `before.totalKeys !== after.totalKeys`
  for a matched repeated site, the comparison returns `inconclusive` instead of
  comparing unequal workloads.
- **Different query templates or non-repeated sites**: sites whose
  `queryTemplateIdentity` differs across revisions, or where either side is not
  `repeated`, are skipped.
- **Runtime behavior and query semantics**: the module does not parse SQL text,
  infer dynamic binding shapes, model prepared-statement cache capacity or
  eviction, estimate cache misses, measure timings, or execute queries against
  a database.
