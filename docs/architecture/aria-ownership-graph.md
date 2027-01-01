# Static ARIA ownership graph checks

`analyzeAriaOwnershipGraph` accepts caller-normalized node and relationship records grouped by document identity. A node has a stable caller-supplied identity distinct from its authored `id`; an `aria-owns` target resolves only when exactly one node in that same document has the referenced ID. Identical IDs in separate documents do not collide. Relationships of other kinds, including `aria-labelledby`, are validated as records but do not enter the ownership graph.

The helper reports self-ownership, strongly connected multi-node ownership cycles, and children reached from more than one distinct owner. Repeated references from one owner to the same child count once. Unresolved targets are listed separately as `not-found` or `ambiguous`, with their source locations and the document inventory's `complete` or `partial` status. An unresolved target is never promoted to a proven ownership conflict. Diagnostic identities and locations use deterministic ordering.

Inputs are bounded to 1,000 documents, nodes and relationships each; identifiers are limited to 128 characters and paths to 512 characters. Source paths are relative, and locations retain the caller's path, line and optional column. Outputs carry Tier 0 `static_tool` attribution only. The caller is responsible for producing normalized records, validating document binding and source locations, and establishing any tool provenance.

This is a static graph projection. It does not parse source, inspect a DOM, execute a browser or determine assistive technology behavior. Partial inventories can leave references unresolved; no absence of diagnostics establishes accessibility conformance.
