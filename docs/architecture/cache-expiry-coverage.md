# Offline cache expiry coverage review

`reviewCacheExpiry` compares caller-normalized cache expiry settings with explicit maximum lifetime requirements, keyed by both `environment` and `resource`. All finite durations use a single documented unit: `seconds` (positive safe integers, `>= 1`).

## Input assumptions

- Callers normalize raw vendor configuration before calling this helper.
- Setting expiry states are explicit:
  - `{ state: 'finite', seconds }` for a positive safe integer duration in seconds.
  - `{ state: 'disabled' }` when expiry is explicitly disabled.
  - `{ state: 'unknown' }` when the effective expiry cannot be determined.
- Requirement maximum lifetime states are `{ state: 'finite', seconds }` or `{ state: 'unknown' }`.
- Zero is rejected rather than interpreted, because vendor semantics for zero vary between immediate expiry and disabled expiry.
- Non-integer, negative, zero, non-finite, non-numeric, and out-of-range durations, unexpected keys, invalid coordinates, and arrays larger than 1000 entries throw a constant error (`invalid normalized cache expiry input`) without echoing raw configuration values.

## Comparison and diagnostics

- Settings and requirements are grouped independently by `(environment, resource)` so identical cache names in different environments do not collide.
- Conflicting settings or conflicting requirements emit `conflicting-settings` or `conflicting-requirements` with all supplied source locations and no selected duration.
- Missing counterparts emit `missing-setting` or `missing-requirement`.
- An explicitly disabled setting against a supplied requirement emits `expiry-disabled` (with `requiredMaxSeconds` when the requirement is finite).
- An `unknown` setting or requirement emits `expiry-not-comparable`.
- Finite settings equal to the requirement emit `at-limit`, finite settings above the requirement emit `over-limit`, and finite settings below the requirement emit no observation.
- Output observations and source lists are deterministically sorted and carry `evidenceLevel: 'model_inferred'`.

## Limits

This is an internal, offline helper with no shared package export, tool execution, or CI verification claim. It does not parse vendor files, choose freshness thresholds, authenticate caller-supplied locations or requirements, or review product tool-cache eviction behavior.
