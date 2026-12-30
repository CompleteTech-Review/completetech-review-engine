# Static `aria-controls` target evidence

`inspectAriaControlTargets` is a bounded internal helper in `@ctr/evidence`.
Its caller supplies normalized document snapshots with a caller-provided
identity, completeness and dynamic-content flags, and nodes with repository
locations, tree-scope identities, optional IDs, and explicitly extracted
`aria-controls` strings. It does not parse source, execute a browser, infer
attributes, or access a live page.

Each nonempty ASCII-whitespace-separated target token produces a result. ID
matching is exact and case-sensitive and is limited to the same document and
tree scope. One match resolves; multiple matches are duplicate; no match is
missing only for a complete, non-dynamic document. Otherwise no match is
unknown. Missing and duplicate results become `aria/controls-target`
observations and pass through `mapAriaRuleEvidence` using caller-supplied
execution provenance and versioned mappings. Unsupported mappings remain
explicitly unmapped.

Inputs are limited to 200 documents, 20,000 nodes, 20,000 target tokens, and
1,000,000 aggregate input characters. The caller must authenticate the
snapshot, extraction, source locations, completeness flags and execution
provenance, and bind them to the reviewed commit. This helper supplies no
authoritative WCAG mapping.

Results provide `static_tool` evidence at most. Target resolution proves
neither keyboard behavior nor WCAG conformance, and says nothing about browser
rendering, accessible names, or issues outside the explicitly extracted
inventory. Unknown results are not findings and do not imply that a target
exists.
