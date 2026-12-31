# Static ARIA error message link evidence

`inspectAriaErrorMessageLinks` is a bounded internal helper in `@ctr/evidence`.
The caller supplies normalized document snapshots with a stable identity,
completeness and dynamic-content flags, and nodes containing repository
locations, tree-scope identities, optional IDs, and explicitly extracted
`aria-invalid` and `aria-errormessage` values. An error-message reference must
be one nonempty ID without ASCII whitespace. The helper does not parse source,
execute a browser, infer attributes, or access a live page.

The recognized invalid values are `true`, `grammar` and `spelling`; `false` is
valid. Missing or unrecognized validity is unknown. A valid control is returned
as `not-invalid` without a target finding. For invalid controls, an exact,
case-sensitive ID match is counted in the same document and tree scope. One
match resolves, multiple matches are duplicate, and no match is missing only
when the document is complete and has no dynamic content. Otherwise no match is
unknown. Missing and duplicate targets produce located
`aria/errormessage-target` observations. Results and observations retain input
document and node order.

Inputs are limited to 200 documents, 20,000 nodes, 20,000 references and
1,000,000 aggregate input characters. Document and tree-scope IDs and locations
must be valid normalized labels and repository-relative locations. The caller
is responsible for authenticating the snapshot, extraction, location
provenance, completeness flags and binding it to the reviewed commit.

Results are `static_tool` evidence at most. They establish only what the
normalized snapshot says about explicit references and supplied validity
states. They do not establish rendered visibility, a WCAG mapping, accessibility
compliance, or that a screen reader announced an error. Unknown results are not
findings and do not imply that a target exists.
