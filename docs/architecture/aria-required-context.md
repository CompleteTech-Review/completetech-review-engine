# Static ARIA required context

`evaluateAriaRequiredContext` checks explicit, caller-normalized roles against a
versioned mapping of required ancestor roles. A finding means that a fully
observed element has no mapped context role anywhere in its resolved ancestor
chain. It reports the element's source coordinate and exactly the WCAG
references provided by that mapping. An empty WCAG list stays empty.

The caller supplies stable node identities and each node's resolved parent
identity. Identity ownership is scoped to one document, so the same identity can
occur in separate documents. Multiple owners for an identity are ambiguous and
make affected walks inconclusive. Walks include intermediate ancestors and stop
at a mapped role. A missing parent, cycle, traversal bound, incomplete document
or dynamic document cannot prove an orphan and increments `inconclusive`.
Unrelated siblings never satisfy context. The evaluator does not infer implicit
roles, resolve ownership, parse source, inspect a DOM or model browser behavior.

Inputs are offline and bounded to 200 documents, 20,000 nodes, 1,000 mapped
roles, 32 allowed roles per mapping, 10 WCAG references per mapping, 128
characters per identity or role, 512 characters per path and 1,000,000 total
identity, role, parent identity and path characters. An ancestor walk is capped
at 128 links. Duplicate identities are retained to detect ambiguous ownership;
duplicate document and mapping role identities are rejected. Diagnostics are
sorted by path, coordinate, document, identity and role. The result includes a
fixed validator version, caller mapping version and Tier 0 `static_tool`
evidence ceiling. This is static evidence only; a caller must bind normalized
input and mappings to its reviewed source snapshot. It does not establish WCAG
conformance or runtime accessibility.
