# Offline architecture transitive impact

`compareArchitectureTransitiveImpact` compares two complete normalized directed
graphs with the `ImportModule` shape used by `import-cycle-delta.ts`. Each record
names one module and lists its direct imports. Every imported module must have a
record, including leaves, and the selected target must occur in both snapshots.
The snapshots must use consistent identities; duplicate module records,
malformed names, missing endpoints, incomplete input and ambiguous identities are
rejected with a fixed error. Names are case-sensitive safe relative identifiers
up to 512 characters. Each snapshot accepts at most 1,000 modules and 10,000
import entries. Duplicate edges are collapsed and inputs are not modified.

The result lists modules present in both snapshots that can reach the selected
target in the head graph but could not reach it in the base graph. The selected
target is included separately and is not listed as its own caller. A one-edge
chain is `direct`; a longer chain is `indirect`. Reverse traversal finds shortest
chains, with lexical ordering choosing consistently among equal-length paths.
Cycles do not repeat modules in a chain. Removed edges and relationships already
present in base do not produce new dependencies. Results are ordered by caller
name.

Each result has a `static_tool` evidence ceiling. This offline helper does not
extract source imports, establish snapshot completeness or identity consistency,
apply boundary policy, execute dependency tools, or authenticate tool execution.
An integration must supply and authenticate both complete snapshots and connect
the result to any ArchGuard policy or finding. No live repository, GitHub, source
extraction, tool execution or agent integration is performed here.
