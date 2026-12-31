# Loop query payload batches

`compareLoopQueryPayloadBatches` is an internal `@ctr/evidence` module that
compares minimum request counts imposed by byte and item limits for repeated
query or data access sites. It follows the same `functionIdentity` and
`siteIdentity` binding rules as [loop query batching](loop-query-batching.md):
stable identities allow a moved line to remain the same site, while names and
line numbers do not bind observations across functions.

## Input assumptions

- Both snapshots declare `complete` and list caller-normalized sites with
  explicit `maxItems` (positive safe integer or `null`), `maxPayloadBytes`
  (positive safe integer or `null`), and `requestOverheadBytes` (non-negative
  safe integer or `null`). `maxPayloadBytes` includes `requestOverheadBytes`.
- The caller supplies one ordered list `itemSizesBytes` of encoded item byte
  sizes (non-negative safe integers) applied identically to both revisions, or
  `null` when sizes are unknown.
- Inventories are limited to 10,000 sites and `itemSizesBytes` is limited to
  100,000 items. Duplicate function/site identities, contradictory function
  names for a single `functionIdentity`, invalid paths/text, and unsafe integer
  values or cumulative byte totals are rejected.

## Packing and diagnostics

For complete inventories and a known `itemSizesBytes` array, each matched
`repeated` site with resolved limits is packed in order using greedy batching:
an item joins the current request when `currentCount < maxItems` and the
remaining byte capacity (`maxPayloadBytes - currentBytes`) fits the item;
otherwise a new request starts with `requestOverheadBytes + itemBytes`.

- **Zero work**: an empty `itemSizesBytes` list produces zero requests and no
  diagnostics.
- **Item cannot fit in an empty request**: when `requestOverheadBytes >
maxPayloadBytes` or `itemBytes > maxPayloadBytes - requestOverheadBytes` on a
  non-empty list, the comparator emits `item-exceeds-empty-request` for that
  revision rather than marking the comparison inconclusive.
- **Increased requests**: when both revisions pack cleanly and the after count
  exceeds the before count, the comparator emits
  `payload-batch-requests-increased` with before/after settings, request counts,
  and `additionalRequests`.
- **Unknowns**: an incomplete inventory, `null` `itemSizesBytes`, or any `null`
  limit on a matched `repeated` site returns `status: 'inconclusive'` with
  `[{ code: 'inconclusive' }]`.

Overflow-safe subtraction avoids `Number.MAX_SAFE_INTEGER` wraparound when
comparing item sizes against capacity. Every result and diagnostic is labeled
`model_inferred`.

This offline comparison performs no database calls, code inspection, or runtime
execution. Its counts are arithmetic projections over caller-supplied sizes and
caps, not measured latency or wire traffic.
