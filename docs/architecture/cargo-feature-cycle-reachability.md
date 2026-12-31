# Cargo feature cycle reachability

`analyzeCargoFeatureCycleReachability` compares caller-supplied base and head
snapshots. It uses the normalized Cargo workspace projection to establish that
metadata resolution is complete, while feature-to-feature references and caller
roots are supplied separately. Cargo dependency metadata does not describe these
feature references well enough to infer them. The helper is internal and offline;
it does not invoke Cargo or read the filesystem.

Each snapshot contains bounded normalized workspace metadata, `featureEdges`
with `{ from, to }` references, and selected `roots`. A reference is the exact
opaque Cargo package ID plus a feature name. Package IDs keep same-named features
in distinct packages separate; callers must resolve renamed dependency aliases
to package IDs before supplying edges. Roots are caller-selected feature nodes.

The helper computes strongly connected components over explicit feature edges.
A component is cyclic when it has multiple nodes or a self edge. For each cyclic
component in head, `status` means:

- `pre_existing_reachable`: the same component existed and was reachable from
  base roots, and head roots still reach it.
- `newly_reachable`: the same component existed but was dormant from base roots,
  and head roots now reach it.
- `new_cycle`: the component did not exist in base and head roots reach it.
- `dormant`: head roots do not reach it.

Reachable groups include a deterministic witness: the lexically first shortest
path from a head root to the component's first sorted member, followed by a
shortest in-component cycle returning to that member. Unreachable groups have an
empty witness. Package and feature comparisons use code-unit ordering.

Bounds are 1,000 workspace packages and roots, 10,000 caller feature edges, and
256 distinct features per package. Malformed or oversized input throws the fixed
`invalid cargo feature cycle input` error. An incomplete normalized workspace,
missing package reference (including a missing external package), or unknown
root makes the whole comparison incomplete and returns no groups, so unresolved
input cannot appear cycle-free.

The result has a `static_tool` evidence ceiling, but does not authenticate the
caller’s data or provenance. Cycles here describe architecture coupling only;
they do not establish that Cargo rejects a feature configuration, nor that a
build, test, or runtime check ran. The caller is responsible for supplying
accurate resolved feature edges and selected roots for both snapshots.
