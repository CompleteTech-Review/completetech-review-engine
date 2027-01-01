# Design token fallback type fit

`evaluateDesignTokenFallbackTypeFit` is an internal offline helper in
`@ctr/evidence`. It checks the terminal token type selected for one consumer in
one named theme against the consumer's caller-declared type. It follows aliases
within that theme and only inspects the explicit ordered fallback candidates
when the primary token is confirmed missing.

## Input assumptions

- Callers normalize theme inventories, token keys, types, consumer locations, and
  explicit reference fallbacks before calling the helper. A fallback candidate
  names a token reference and its source location; fallback literals and inferred
  CSS syntax are outside this contract.
- Theme names are unique. Token keys are unique within each theme. `complete`
  means the caller asserts that the theme inventory is complete for this check.
- A token's type is read from its terminal definition. Types declared on aliases
  are ignored. Alias chains stay within their theme.
- Usage identity is `(theme, file, line, key)`. Identical usages are deduplicated;
  conflicting type or fallback data for one identity is rejected.

## Selection and outcomes

For each usage, the helper first resolves the primary key. A resolved primary is
reported as `primary` or `primary-mismatch`; its fallbacks are not inspected. If
the primary is confirmed missing in a complete inventory, fallback references
are considered in caller order. Missing candidates in a complete inventory are
skipped. The first candidate that resolves to a terminal token is selected and
reported as `fallback-match` or `fallback-mismatch` according to its terminal
type. The selected terminal key, consumer location, candidate source location,
and type labels are returned; raw style values are neither accepted nor emitted.

An absent key in an incomplete inventory, a missing theme, an alias cycle, or a
terminal token without a declared type produces `uncertain`. These cases do not
prove a type mismatch and stop fallback selection where encountered. When all
explicit candidates are confirmed missing, the result is `exhausted`.

Results are ordered by usage identity and do not depend on inventory, token, or
usage input ordering. The helper has bounded input and resolution sizes and
performs no I/O or rendering. Its result is static analysis evidence only; it
does not establish that a visual test, build, or live theme check ran. Inventory
completeness and the correctness of caller normalization remain caller
responsibilities. The contract allows at most 500 themes, 20,000 total tokens,
5,000 usages, 1,000 fallback references per usage, 5,000 combined primary and
fallback candidates, and 1,000,000 alias resolution steps. Labels and types are
limited to 1,024 characters each and 1,000,000 total characters.
