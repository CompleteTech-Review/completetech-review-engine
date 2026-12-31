# Loop batch capacity

`compareLoopBatchCapacity` extends the offline batching analysis in
[`loop-query-batching.md`](loop-query-batching.md) to answer how many input items
a repeated access site can serve within an explicit per-site call budget.

It reuses the `LoopQueryBatchSite`, `LoopQueryBatchSnapshot`, and
`QueryBatchMultiplicity` types and the same stable `(functionIdentity,
siteIdentity)` binding rules. Moved sites keep matching across file and line
changes when their identities match.

## Calculation

For each matched repeated site with resolved positive safe integer batch sizes
and a caller-supplied non-negative safe integer `callBudget`:

- `supportedItems = BigInt(callBudget) * BigInt(batchSize)` (returned as an exact
  decimal string so products beyond `Number.MAX_SAFE_INTEGER` do not lose
  precision).
- `lostCapacity = max(0, before.supportedItems - after.supportedItems)` (exact
  decimal string).
- When `itemCount` is supplied (a non-negative safe integer):
  - `calls = ceil(itemCount / batchSize)`, computed as integer quotient plus one
    when there is a remainder.
  - `exceedsBudget = BigInt(itemCount) > supportedItems`, equivalent to
    `calls > callBudget`.
  - `spareItems = max(0, supportedItems - BigInt(itemCount))` (exact decimal
    string).
  - `newlyExceedsBudget = !before.exceedsBudget && after.exceedsBudget`.
  - `callsUnchanged = before.calls === after.calls`, allowing callers to see
    reduced spare capacity even when the workload call count stays stable.

Whenever `lostCapacity > 0`, a `batch-capacity-reduced` diagnostic is emitted.
All entries and diagnostics are ordered deterministically by site identity key.

## Separate tracking and inconclusive states

When inventories are complete and `callBudget` is provided:

- Matched repeated sites with a `null` batch size on either side are recorded in
  `unresolvedSizes`.
- Matched sites with `unknown` multiplicity on either side are recorded in
  `unknownMultiplicity`.
- Sites present only in `before` or only in `after` are recorded in
  `unmatchedSites`.

If any unresolved size or unknown multiplicity entry is present, `status` is
`inconclusive` and matching `inconclusive` diagnostics are emitted alongside the
comparisons of resolved sites.

Incomplete snapshots (`complete: false`) return `inconclusive` with reason
`incomplete-inventory` and empty lists. A missing `callBudget` (`null`)
returns `inconclusive` with reason `missing-call-budget` without assigning or
inferring a budget. Duplicate site identities, contradictory function names for
one function identity, unsafe integers, and inventories larger than 10,000 sites
are rejected.

## Scope and limits

Every result is `model_inferred`. This helper runs offline on caller-supplied
fixtures with no external tool execution and no package barrel changes. It does
not inspect or execute code, measure or predict latency, or assign call budgets.
