# Static ARIA relationship target evidence

`inspectAriaRelationshipTargets` is a bounded internal helper in `@ctr/evidence`.
Its caller supplies already normalized document snapshots. Each document has a
stable caller-provided identity, completeness and dynamic-content flags, and
nodes with repository locations, tree-scope identities, optional IDs, and
explicitly extracted `aria-labelledby` or `aria-describedby` strings. The
helper does not parse source, execute a browser, infer attributes, or access a
live page.

Each nonempty ASCII-whitespace-separated IDREF token produces a result. ID
matching is exact and case-sensitive, and counts are limited to the same
document and tree scope. One match resolves; multiple matches are duplicate;
zero matches are missing only when the document inventory is complete and has
no dynamic content. Otherwise zero matches are unknown. Missing and duplicate
results produce located `aria/labelledby-target` or
`aria/describedby-target` observations that can be passed to the existing ARIA
mapping. This helper supplies no WCAG mapping; mapping remains the
responsibility of the reviewed mapping snapshot.

Inputs are limited to 200 documents, 20,000 nodes, 20,000 relationship tokens,
and 1,000,000 aggregate input characters. Document and tree-scope IDs and
locations must be valid normalized labels and repository-relative locations.
The caller is responsible for authenticating the snapshot, its extraction,
location provenance, completeness flags and binding it to the reviewed commit.

Results are `static_tool` evidence at most. They establish only what the
normalized snapshot says about ID references. They do not establish accessible
names, successful browser rendering, accessibility compliance, WCAG conformance,
or the absence of issues outside the explicitly extracted inventory. Unknown
results are not findings and do not imply that a target exists.
