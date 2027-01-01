# Offline cache entry TTL inversion review

`reviewCacheEntryTtlInversion` compares explicitly supplied parent and derived cache entries along caller-confirmed dependency edges. Entries use a namespace and key identity, a common fill instant in integer milliseconds, and either an exact positive finite lifetime or an unknown lifetime. An inversion is reported when a derived entry's computed expiry is later than the earliest finite expiry among all its declared parents; the result includes every tied limiting parent and the exact positive gap.

## Input assumptions

- Callers provide at most 1000 entries and 1000 dependency edges. Entry namespaces and keys are bounded identities matching `/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/`, with at most 128 characters.
- Each entry includes `filledAtMs` (a non-negative safe integer), a lifetime `{ state: 'finite', ms }` with a positive safe integer duration or `{ state: 'unknown' }`, explicit `coordinatedInvalidation` and `renewal` booleans, and a bounded source coordinate.
- Each dependency names existing parent and derived entries and sets `confirmed: true`. The caller supplies the dependency; the helper does not infer edges from names or cache contents.
- Finite comparisons require equal fill instants and safe-integer expiry sums. Unknown lifetimes, different fill instants, coordinated invalidation, and renewal are reported in `unknownLifetimes` and are not compared as ordinary TTL inversions.
- Entry identity and grouping use `JSON.stringify([namespace, key])`, so namespace/key pairs cannot collide through delimiters. Unexpected fields, duplicate identities, invalid references, malformed values and oversized arrays throw a constant error without echoing input.

## Interpretation and limits

Results are deterministic under input permutation and carry `model_inferred` evidence. They describe only the caller's normalized snapshot and its explicit assumptions. Real cache products may use different expiry semantics or additional invalidation and renewal behavior. An inversion does not establish that stale data was served, that a dependency edge is correct, or that the supplied entries are complete. This private offline module makes no external calls and is not activated at runtime.
