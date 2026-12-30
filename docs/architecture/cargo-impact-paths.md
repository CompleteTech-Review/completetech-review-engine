# Cargo transitive impact paths

`compareCargoImpactPaths` compares two previously decoded Cargo metadata records
for a selected workspace member. It projects each record with
`projectCargoWorkspaceGraph`, then delegates shortest path and newly reachable
caller calculation to `compareArchitectureTransitiveImpact`. It is internal,
offline, and does not invoke Cargo or access the filesystem.

The selected member is identified by its exact opaque package ID in both
snapshots. Its workspace module label must remain unchanged. Labels for every
other package ID retained across both snapshots must also remain unchanged so
the normalized graph helper compares stable identities. Only retained workspace
members are eligible impact results. External packages are omitted by the
existing graph projection, and the projection's treatment of dependency kinds
is preserved.

The graph helper chooses the lexically first shortest chain among equal length
paths, labels one-edge chains `direct` and longer chains `indirect`, and handles
cycles without repeating modules. Reordering package, member, node, or edge
metadata does not change the output. Optional changed member IDs are checked
against the union of workspace members in both snapshots; unknown IDs produce
sorted diagnostics without changing the impact calculation.

If either projected graph is incomplete, or the selected or retained member
identity is missing or inconsistent, the result is incomplete and contains no
impact conclusions. Diagnostics are deterministic and bounded: metadata bounds
come from the graph adapter, and at most 1,000 changed member IDs are accepted.
The result has a `static_tool` evidence ceiling. It does not authenticate
metadata provenance, claim Cargo execution, establish CI or test results, or
make a policy finding.
