# Static ARIA `aria-labelledby` reference cycle evidence

`inspectAriaLabelReferenceCycles` is a bounded internal helper in `@ctr/evidence`
that inspects caller-normalized document snapshots for cycles spanning distinct
elements in `aria-labelledby` references. It shares the input contract and
size limits of `inspectAriaRelationshipTargets`: up to 200 documents, 20,000
nodes, 20,000 IDREF tokens, and 1,000,000 aggregate input characters. It does
not parse source code, run a browser, compute accessible names, or access any
live service.

## Supported input and graph semantics

Each document supplies a unique `id`, completeness and dynamic-content flags,
and a list of normalized nodes with valid repository-relative locations,
`treeScope` identities, optional element `id` values, and explicitly extracted
`ariaLabelledby` / `ariaDescribedby` strings. Sparse arrays, duplicate
document IDs, control characters, invalid paths, and inputs exceeding the
configured bounds throw `invalid normalized input`.

The helper builds one directed graph per document, scoped strictly to each
`(document.id, treeScope)` pair:

- ID matching is exact and case-sensitive.
- Missing IDs and duplicate IDs within the same document and tree scope are not
  treated as proven edges.
- Equal IDs in different documents or different tree scopes remain isolated.
- Repeated reference tokens between the same source and target are deduplicated
  into a single edge.
- Valid self-references (`id` referencing itself) are excluded from the
  multi-element cycle finding.

## Component reporting and determinism

Documents, nodes, and outgoing edges are sorted using locale-independent
code-unit comparisons before graph traversal. Strongly connected components are
computed iteratively (Tarjan's algorithm) so deep chains do not overflow the
call stack.

Each cyclic component with at least two distinct elements is reported once with:

- stable source locations for all members in the component,
- a shortest real cycle witness starting from the canonically first member,
  capped at 16 distinct nodes (`witnessTruncated: true` when longer), and
- one `aria/labelledby-reference-cycle` observation anchored at the first
  member location.

Incoming nodes outside a cycle and shared acyclic suffixes are excluded from
the reported component.

## Limitations

Results are `static_tool` evidence at most. They establish only what the
normalized snapshot explicitly states about unique `aria-labelledby` edges.
They do not compute accessible names, establish a WCAG failure or conformance,
or prove the absence of cycles involving missing, duplicate, dynamic, or
unextracted references.
