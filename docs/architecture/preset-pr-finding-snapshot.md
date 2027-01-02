# Input snapshot for preset PR finding rates

`presetPrFindingRatesReport` in `packages/evaluation/src/preset-pr-finding-rates.ts`
captures a single validated plain-data snapshot of `input.evaluations` and
`input.mappings` via `captureMappedInlineCommentsInput` from
`packages/evaluation/src/mapped-inline-comments.ts` before calling
`groupedReceiptReport` or aggregating per-PR and unmapped rows.

Previously, `presetPrFindingRatesReport` passed `input.evaluations` to
`groupedReceiptReport` and then iterated `input.evaluations` and `input.mappings`
directly. If a caller exposed changing getters, non-plain array properties, or
mutated collections between passes, the grouped totals and the per-PR or unmapped
confusion counts could be derived from different receipts or mappings.

The reused snapshot capture guarantees that:

- `input` is a non-array, non-proxy object with enumerable own data properties for
  `evaluations` and `mappings` (rejecting accessors/getters on those properties);
- both `evaluations` and `mappings` are dense, non-proxy arrays within the configured
  bounds and without extra named, non-enumerable, symbol, or accessor properties;
- each entry in `evaluations` and `mappings` passes `evaluationDocumentDigest`
  (rejecting proxies, accessors, `toJSON` hooks, symbol/non-enumerable keys,
  non-plain prototypes, non-JSON or unsafe numeric values, and oversized documents)
  and is detached with `JSON.parse(JSON.stringify(...))`.

All downstream grouped aggregation, replay deduplication, mapping validation
(including rejecting non-object/array mapping entries, incomplete runs, duplicate
case mappings, empty repositories, invalid PR numbers, and preset mismatches),
repository normalization (`trim().toLowerCase()`), unmapped counts, null ratios,
public report shape, and scoring rules remain unchanged.

For accepted inputs, every group's mapped per-PR counts plus its `unmapped` counts
reconcile exactly with the corresponding `groupedReceiptReport` totals under input
permutation.

This offline helper does not verify external mapping authenticity, live GitHub
publication, durable storage, or tenant isolation; callers remain responsible for
supplying trusted, same-tenant inputs.
