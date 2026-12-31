# CleanCode clone family joining

`detectCloneFamilyJoins` identifies newly introduced clone pairs that bridge two
previously separate, nontrivial groups (connected components) of duplicated blocks.
It is an internal helper in `@ctr/evidence` that does not execute `jscpd` or assert
functional equivalence.

## Design and reuse

The helper delegates snapshot validation, completeness checks, intra-snapshot
identity consistency, unordered pair canonicalization, and head changed-line
overlap to `compareCloneBlockRegressions`. It then builds undirected connected
components over the complete `base` pair inventory using an iterative disjoint-set
union keyed by stable block ID.

For each new head regression returned by `compareCloneBlockRegressions`:

- If either endpoint does not appear in a nontrivial base component (at least two
  distinct blocks and one pair), it is ignored as an untracked endpoint.
- If both endpoints share the same base component root, the edge is ignored as an
  internal shortcut regardless of clone length or file span.
- If the endpoints belong to distinct nontrivial base components, the edge is
  reported as a join with head connecting coordinates, changed-line overlap flags,
  and deterministic witnesses for both former base families.

Each family witness uses base coordinates and is anchored by the lexicographically
smallest block ID (`rootId`) and the lexicographically smallest canonical base pair
(`witnessPair`), along with deduplicated `blockCount` and `pairCount`. Reversed
pairs and moved blocks therefore produce stable results as long as block IDs
remain consistent across snapshots.

## Input assumptions and bounds

- Both `base` and `head` must be complete pair inventories (`complete: true`); an
  incomplete snapshot returns `incomplete_snapshot` with no joins.
- Block IDs must map to consistent coordinates within each snapshot; conflicts
  return `ambiguous_block_identity` with no joins. Across snapshots, a single ID
  may move to new coordinates.
- Self-pairs (`first.id === second.id`) and malformed records throw
  `NormalizationError('invalid_input')`.
- Graph work is bounded by `compareCloneBlockRegressions` and local guards to at
  most 2,000 pairs per snapshot (4,000 distinct base blocks) and 256 characters per
  block ID, throwing `NormalizationError('size_limit')` when exceeded.
- The evidence ceiling is `static_tool`. Callers remain responsible for collecting
  complete inventories, assigning stable block identities, computing changed lines,
  and supplying trustworthy executed-tool provenance. No tests, drills, or load
  tests are implied by this output.
