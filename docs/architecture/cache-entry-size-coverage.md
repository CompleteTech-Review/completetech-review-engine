# Offline cache entry size coverage

`reviewCacheEntrySizeCoverage` compares caller-normalized producer maximum encoded-entry sizes with explicit per-item cache ceilings. Both inventories are bounded to 1000 records and keyed by `(environment, namespace, cache)`. Every producer is compared independently, so multiple producers sharing one cache retain their producer and configuration coordinates. An equal total is `at-limit`; a larger producer total is `exceeded-limit`; a smaller total emits no observation. These observations carry `model_inferred` evidence.

## Supported inputs

- Identities and producer/configuration names are bounded strings using letters, digits, `_`, `.`, `:`, or `-`; source coordinates are bounded caller-supplied file names and optional positive line numbers.
- A ceiling uses `{ state: 'known', bytes }`, `{ state: 'unset' }`, or `{ state: 'unknown' }`. A producer uses `{ state: 'known', bytes }`, `{ state: 'unknown' }`, or `{ state: 'dynamic' }`.
- Comparable values must use the literal unit `bytes` and the same accounting convention: `encoded-entry` or `encoded-entry-plus-overhead`.
- Optional `overheadBytes` is included in that side's total. Each size and overhead must be a nonnegative safe integer; a sum outside the safe integer range is unresolved.
- Missing ceilings, unset or unknown bounds, dynamic encoding, incompatible units or accounting conventions, and unsafe arithmetic are reported as unresolved with a reason. Duplicate matching ceiling records are also unresolved because there is no single unambiguous ceiling.

## Limits

This helper consumes normalized data only. It does not parse configuration files, inspect payloads, infer compression, calculate aggregate memory, apply expiration policy, execute cache operations, or verify that a producer enforces its declared maximum. Source coordinates and normalized identities are not authenticated. The result is a static model-inferred comparison, not runtime or load-test evidence.
