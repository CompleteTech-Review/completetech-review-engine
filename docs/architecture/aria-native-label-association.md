# Static native label association evidence

`inspectAriaNativeLabelAssociation` is an internal bounded helper in
`@ctr/evidence`. Callers provide normalized documents, stable document and
tree-scope identities, repository locations, explicit `label for` values, IDs,
and the caller's normalized labelability knowledge. The helper does not parse
HTML, infer native semantics, or access a live page.

Each explicit `for` value is compared exactly and case-sensitively with IDs in
the same document and tree scope. One known labelable candidate resolves,
multiple candidates are duplicate, one known non-labelable candidate is
non-labelable, and no candidate is missing only in a complete non-dynamic
inventory. All other cases are unknown. Multiple labels can resolve to the
same target. Hidden inputs are handled according to the supplied native
labelability fact; callers should mark `input type=hidden` as non-labelable.
Unknown custom element semantics remain unknown. Missing, duplicate and known
non-labelable results produce located observations through the caller's
versioned ARIA rule mapping.

Inputs are limited to 200 documents, 20,000 nodes, and 1,000,000 aggregate
input characters. Locations must be repository-relative. The caller is
responsible for authenticating the snapshot, extraction, native-semantics
classification, completeness and dynamic-content flags, and binding them to a
reviewed revision. Results and mapped observations are `static_tool` evidence
at most. No sandbox integration or browser test is included. This helper does
not compute accessible names, inspect implicit label nesting, establish
rendered browser behavior, or prove accessibility conformance.
