# i18next fallback cycle impact analysis

`analyzeI18nextFallbackCycleImpact` compares two caller-supplied snapshots
(`before` and `after`) to identify which previously resolvable translation
requests lose their value because an explicit ordered fallback chain now enters
a cycle. It is an internal, offline helper that emits `evidenceLevel: 'static_tool'`.

## Identity and resolution model

Each resource slot and request is identified by the tuple
`(locale, namespace, keyPath)`. Equal key paths in different locales or
namespaces are distinct, and different keys traversing the same locales are
isolated from one another.

Fallback edges are explicit and ordered per source key (`from -> targets`).
Resolution proceeds strictly left-to-right:

1. If the current key has a concrete available resource, resolution succeeds
   immediately and masks any outgoing fallback edges (including cycles).
2. If the current key is unavailable, each target in `targets` is tried in the
   supplied order.
3. A non-cyclic missing branch falls through to the next target in order.
4. Entering a cycle stops that lookup path immediately; a reachable alternative
   later in the ordering does not mask an earlier cycle, whereas an earlier
   successful lookup wins before a later cycle is entered.

## Uncertainty and bounds

Set `complete: true` on a snapshot only when its concrete resources and fallback
edges are complete for the analyzed scope. Incomplete `before` or `after`
inventories mark the result `status: 'uncertain'` with
`incomplete-before-inventory` and/or `incomplete-after-inventory`, and requests
whose classification depends on omitted entries are placed in
`uncertainRequests` rather than reported as definite cycle impacts.

Input sizes, resolution steps, affected request counts, and witness lengths are
bounded by `I18NEXT_FALLBACK_CYCLE_IMPACT_LIMITS`. Affected requests are sorted
deterministically by canonical key id, each carrying both a bounded witness path
and a canonical closed cycle witness. Witnesses longer than `maxWitnessLength`
are truncated with `witnessTruncated: true` / `cycleTruncated: true`.

## Out of scope

This helper does not parse raw translation syntax, resolve nesting references,
interpret i18next runtime options, infer default fallback chains, or execute
live i18next calls.
