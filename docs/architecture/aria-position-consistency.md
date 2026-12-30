# ARIA position consistency evidence for AccessFirst

`evaluateAriaPositionConsistency` checks set-level consistency of
`aria-posinset` and `aria-setsize` values across normalized, caller-supplied
observations that carry explicit set membership (`ownership: 'resolved'` and a
`setId`). It does not inspect markup, infer DOM order or nesting, run a browser,
or invent new WCAG rules.

Within each resolved set, the helper reports two conflicts:

- `duplicate_posinset`: two or more distinct items declare the same explicit
  `aria-posinset` value.
- `conflicting_set_size`: items in the same set declare more than one distinct
  known positive `aria-setsize` value.

Unknown sizes (`aria-setsize` value `-1`) and omitted sizes are respected and
never conflict with known sizes or each other; unknown sizes are counted in
`unknownSizeCount`. Partial views such as virtualized lists and non-contiguous
position ranges produce no conflict when observed positions are distinct and
known sizes agree. Validation of individual attribute values (for example,
checking `posInSet <= setSize` on a single item) remains separate.

Items with `ownership: 'unresolved'` are excluded from set grouping and counted
in `unresolvedOwnership` so ownership is never guessed from source order.
Distinct sets and nested groups are evaluated independently by their supplied
`setId`.

All provenance, mappings, rules, and source locations are validated up front
through `mapAriaRuleEvidence`. Conflict diagnostics are mapped through the same
helper, preserving exact source coordinates and returning Tier 0 `static_tool`
evidence only. Stale or mismatched mapping versions produce `mapping: 'unmapped'`
with an empty `wcag` list. Non-executed provenance, duplicate `itemId` values,
sparse arrays, invalid coordinates, and out-of-range attribute values reject the
call with `invalid normalized input`.

This internal module does not modify shared exports, manifests, UI, or CI, and
does not establish conformance or assistive technology behavior. Integration
owners must supply authenticated execution provenance, normalized checker
observations with resolved set membership, and reviewed WCAG mappings.
