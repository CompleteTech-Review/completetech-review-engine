# Loop query batch key locality

`compareLoopQueryBatchKeyLocality` compares caller-normalized keyed read
observations when deduplication is explicitly limited to a single batch. Each
observation supplies stable loop, site, and query identities, source location,
explicit reuse scope, ordered caller-owned key tokens, and ascending exclusive
batch end offsets.

## Supported input

Inventories are limited to 10,000 sites, 10,000 keys per site, 100,000 total
keys per snapshot, and 10,000 batches per site. Identity strings, names, and key
tokens are bounded to 512 characters without control characters. Batch
boundaries must be strictly increasing positive safe integers whose final
offset matches the length of the key list (or empty when there are no keys).
Duplicate `(loopIdentity, siteIdentity)` pairs and contradictory loop names for
the same loop identity are rejected.

## Comparison rules

Matched sites are paired by `(loopIdentity, siteIdentity)` when both snapshots
are complete and share the same `queryIdentity`. Only sites where both
revisions explicitly report `reuseScope: 'batch-local'` are compared. Missing
inventories, null key lists, null batch boundaries, `'unknown'` reuse scope, or
changed key multisets (different total length, distinct keys, or key
frequencies) return `inconclusive` without emitting partial diagnostics.

For each matched pair with the same key multiset, the comparator counts:

- `distinctKeysPerBatch`: unique keys inside each batch slice (duplicates within
  a batch collapse to one read)
- `batchLocalReads`: sum of `distinctKeysPerBatch` across all batches
- `globalDistinctKeys`: unique keys across the whole observation list
- `additionalReads`: `batchLocalReads - globalDistinctKeys`

A `batch-key-locality-lost` diagnostic is emitted only when `additionalReads`
increases in `after`. Equal batch sizes with worse grouping trigger a finding;
equivalent permutations within a batch or across reordered batches do not.
Short tail batches are handled directly by the final boundary offset. Reported
diagnostics contain counts and source locations only; raw key contents are never
emitted.

## Evidence boundaries

Results are deterministic and `model_inferred`. This internal offline helper
does not inspect or execute code, infer query semantics, estimate latency, model
persistent cache hits, or simulate database execution.
