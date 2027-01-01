# Cargo dependency kind comparison

`compareCargoDependencyKinds` compares the dependency kinds in two already
decoded Cargo resolve graphs. It is an internal offline helper: it does not
invoke Cargo, inspect target expressions, read files, or mutate the inputs.

## Comparison rules

- Edges are keyed by exact `resolve.nodes[].id`, `deps[].pkg`, and the literal
  `dep_kinds[].target` value. Package display names and dependency aliases do
  not participate, so same-name packages with different IDs remain distinct.
- Only edges whose source and destination IDs are workspace members in both
  snapshots are compared.
- A change is reported when an edge was development-only in the base snapshot
  and has a normal kind in the head snapshot at the same target. Cargo's
  `kind: null` and omitted kind both mean `normal`.
- Reordered or repeated kind entries are collapsed. Concurrent kinds are kept
  together, so an edge that was both development and build is not considered
  development-only.
- Target strings are compared literally. The helper never evaluates `cfg`
  expressions or infers whether a target condition applies.
- Results contain both opaque package IDs and the target condition. Changes
  and diagnostics are sorted deterministically.

## Incomplete input

Absent resolve data, missing workspace member nodes, unresolved package IDs,
and missing or empty `dep_kinds` inventories make the result inconclusive. An
inconclusive result has no changes, preventing partial metadata from appearing
to prove a dependency-kind transition. Malformed data, duplicate IDs, sparse
arrays, or input beyond the bounds is rejected with a fixed error message.

## Evidence limits

This helper compares only caller-supplied decoded metadata. It does not
authenticate its provenance or establish that Cargo ran, and it does not
evaluate target expressions.
