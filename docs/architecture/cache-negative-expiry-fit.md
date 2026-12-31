# Offline negative cache expiry fit review

`reviewCacheNegativeExpiry` checks caller-normalized negative cache retention policies against explicitly supplied maximum visibility delay limits for newly created records. All finite durations use `seconds` (positive safe integers, `>= 1`).

## Input assumptions

- Callers normalize vendor cache configuration and freshness bounds before calling this helper.
- Policies are scoped by `(environment, keySpace)` and either `{ kind: 'default' }` (inherited default) or `{ kind: 'key', key }` (per-key override).
- Visibility limits are scoped by `(environment, keySpace)` with an optional per-key scope (omitted scope defaults to `{ kind: 'default' }`).
- Tagged retention states distinguish disabled negative caching from indefinite retention:
  - `{ state: 'finite', seconds }` for a positive safe integer duration in seconds.
  - `{ state: 'disabled' }` when negative caching is explicitly turned off.
  - `{ state: 'indefinite' }` when negative entries are retained without expiry.
  - `{ state: 'unknown' }` when effective retention cannot be determined.
- Optional `hitTtl` is validated with the same tagged retention schema and reported alongside findings without ever substituting for `missRetention`.
- Creation invalidation states are explicit:
  - `{ state: 'bypass' }` when creation bypasses negative cache entries.
  - `{ state: 'guaranteed-invalidation' }` when creation is guaranteed to invalidate matching miss entries.
  - `{ state: 'none' }` when no bypass or invalidation guarantee applies.
  - `{ state: 'unknown' }` when the invalidation guarantee cannot be established.
- Zero is rejected for finite durations so vendor-specific meanings of zero (disabled vs. indefinite vs. immediate expiry) are never inferred.
- Arrays are bounded to 1000 entries and unique evaluation targets are bounded to 1000. Invalid shapes, unexpected keys, invalid identities or source coordinates, and out-of-range values throw a constant error (`invalid normalized cache negative expiry input`) without echoing raw input values.

## Comparison and diagnostics

- Key spaces are evaluated independently by `(environment, keySpace)`. Per-key overrides replace the inherited default for their key while inheriting the key-space default limit when no key-specific limit is supplied. A key-specific limit with no matching override inherits the key-space default policy.
- Conflicting policies or limits emit `conflicting-policies` or `conflicting-limits` with all supplied source locations and no selected duration.
- Missing counterparts emit `missing-policy` or `missing-limit`.
- Explicitly disabled negative caching emits no observation.
- Explicit `bypass` or `guaranteed-invalidation` on creation emits no observation even when miss retention exceeds the limit or is indefinite.
- An `unknown` miss retention or visibility limit emits `not-comparable`.
- Finite miss retention equal to the limit emits `miss-at-limit`.
- Finite miss retention above the limit emits `miss-over-limit` when invalidation is `none`, or `invalidation-unknown` when invalidation is `unknown`.
- Indefinite miss retention emits `indefinite-retention` when invalidation is `none`, or `invalidation-unknown` when invalidation is `unknown`.
- Finite miss retention strictly below the limit emits no observation.
- Observations and their `sources` lists are deterministically sorted and carry `evidenceLevel: 'model_inferred'`.

## Limits

This is an internal, offline helper with no package export change, external tool execution, traffic simulation, or CI verification claim. It does not invent freshness targets, parse vendor configuration files, or prove that runtime invalidation guarantees hold.
