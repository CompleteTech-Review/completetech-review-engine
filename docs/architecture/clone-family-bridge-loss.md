# Offline clone family bridge-loss detection

`detectCloneFamilyBridgeLoss` compares two complete, caller-normalized jscpd
clone snapshots (`base` and `head`) against complete file inventories and
optional explicit block correspondences. It identifies surviving pairs inside
retained clone families with unchanged membership that become undirected bridge
edges after another match disappears.

Both snapshots must be marked `complete: true`, supply complete file inventories
(`complete: true`), carry trusted Tier 0 `jscpd` provenance with the same tool
version, and declare origin `executed`. Non-executed origins (`caller_claimed`,
`model_inferred`), mismatched tool versions, incomplete reports or inventories,
and unknown origins are rejected with fixed normalization errors. Only
`static_tool` evidence is emitted.

Every clone block path in `pairs`, optional `observedBlocks`, and optional
`correspondences` is validated as a repository-relative POSIX path (a single
leading `./` is normalized) and checked against its snapshot's complete file
inventory. Missing file coverage, duplicate normalized inventory paths, sparse
arrays, and duplicate correspondence endpoints are rejected.

Block identity follows the same rules as `clone-family-split`:

- If a `base` block has an explicit correspondence `{ base, head }`, it matches
  only that `head` block. Neither endpoint can implicitly collide with an
  unmapped block sharing the same coordinates on the other side.
- Otherwise, a block matches implicitly by identical normalized coordinates
  `(path, start, end)`.

Only families with at least two members whose exact member set maps
bijectively onto a single connected component of the same size on `head` are
compared. Disconnected (split), shrunk, expanded, or merged families are
ignored. Duplicate and reversed clone pairs collapse deterministically, and
self-loops are excluded from bridge computation.

Bridge edges and the two resulting side sizes are computed with an iterative
Tarjan DFS in linear time over each retained component. A diagnostic is emitted
only for a surviving pair that was not a bridge on `base`, becomes a bridge on
`head`, and occurs alongside at least one disappeared `base` pair. Each
diagnostic includes both endpoint locations (`base` and `head`), the sorted
`sideSizes` tuple, and factual edge/member counts. No severity, developer
intent, maintenance cost, or code excerpts are emitted.

Input bounds match existing evidence helpers: at most 2,000 clone pairs, 5,000
inventory files, 4,000 observed blocks per snapshot, 4,000 explicit
correspondences, and 4,000 graph nodes per snapshot. This internal offline
helper stays package-private and does not run jscpd, parse raw reports, or wire
into package exports, execution, UI, or policy.
