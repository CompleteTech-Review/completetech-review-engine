# CleanCode clone family indirect expansion

`detectCloneFamilyIndirectExpansion` measures the indirect connectivity effect of
newly introduced clone pairs between previously separate `jscpd` clone families.
It is an internal offline helper in `@ctr/evidence` that does not execute `jscpd`,
change public package exports, or infer maintenance cost.

## Design and reuse

The helper reuses the normalized snapshot shape (`CloneBlockSnapshot`), stable
block identity contract (`CloneBlockIdentity`), pair bounds, and head-side
changed-line indexing (`indexChangedLines`) used by `clone-block-regressions` and
`clone-family-joining`.

After validating both snapshots and checking completeness and intra-snapshot
identity consistency:

- Connected components on `base` are computed with an iterative disjoint-set union
  keyed by stable block ID.
- An undirected adjacency list on `head` is built from all deduplicated head pairs
  (including head-only bridge blocks) with each neighbor list sorted
  lexicographically by block ID.
- For each surviving block (present in both `base` and `head`) whose head
  coordinates overlap `changedFiles`, a breadth-first search runs on `head`.
- Because neighbor lists are sorted lexicographically, BFS records the
  lexicographically smallest shortest path to every reachable block without
  enumerating all paths.

A reachable block is counted as an indirect peer when:

- It is a surviving block present in both `base` and `head`.
- It belonged to a different connected component on `base`.
- Its shortest path length on `head` is at least two pairs (direct neighbors,
  including direct new neighbors, are excluded).

Each affected changed surviving block emits one `clone-family-indirect-expansion`
diagnostic containing its head coordinates, `indirectPeerCount` (count of distinct
indirect peers), and canonically sorted `peers` with each peer's head coordinates
and deterministic `witnessPath`.

## Input assumptions and bounds

- Both `base` and `head` must be complete pair inventories (`complete: true`); an
  incomplete snapshot returns `complete: false` with `reason: 'incomplete_snapshot'`.
- Conflicting coordinates for the same block ID within a single snapshot return
  `complete: false` with `reason: 'ambiguous_block_identity'`. Across snapshots,
  a single ID may move to new coordinates; changed-line overlap and witness paths
  use head coordinates.
- Self-pairs, sparse arrays, and malformed records throw
  `NormalizationError('invalid_input')`.
- Bounds match neighboring helpers: at most 2,000 pairs and 4,000 distinct blocks
  per snapshot (`NormalizationError('size_limit')`), and 256 characters per block
  ID (`NormalizationError('invalid_input')`).
- Emitted results are bounded to `static_tool` evidence (`source: 'static_tool'`
  and `evidenceCeiling: 'static_tool'`). No tests, drills, or load tests are
  implied.
