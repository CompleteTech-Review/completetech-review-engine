# Offline Markdown footnote cycle regressions

`compareMarkdownFootnoteCycles` compares caller-extracted local footnote uses
and definitions in base and head snapshots. It reports new cycles only when
both inventories are declared complete, because an incomplete base cannot
establish that a head cycle is new. Body
references have no `owner`. Every reference inside a definition must include an
explicit owner containing that definition's document path and normalized label;
the helper never guesses ownership from source lines or Markdown layout.

Definitions resolve using the conventions of `resolveMarkdownReferences`:
callers provide renderer-normalized labels, matching is exact after that
normalization, and definitions are scoped to the exact document path. A
definition label is traversable only when exactly one definition matches. A
reference edge is traversable only when its target is unique. Missing,
ambiguous and incomplete-inventory targets therefore cannot establish a
definite cycle. Cycles are reported only when reachable from a body reference;
an unused cyclic definition is ignored. Head cycles are compared with the
cycles reachable from the same stable body occurrence in base.

The traversal is bounded to 1,000 visits per body occurrence, and snapshots
allow at most 1,000 uses and definitions. Paths, labels, positive source lines
and stable occurrence IDs are validated; IDs must be unique per snapshot.
Witnesses identify the reference lines along one deterministic traversal path.
Inputs must use normalized labels and trustworthy stable IDs, ownership,
provenance and completeness. This helper does not parse or render Markdown,
fetch links, or assert that a renderer recursively expands footnotes. Its
`static_tool` evidence level describes only this offline analysis.
