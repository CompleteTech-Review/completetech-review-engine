# Offline clone family split detection

`detectCloneFamilySplits` compares two complete, caller-normalized jscpd clone
snapshots (`base` and `head`) against complete file inventories and optional
explicit block correspondences. It identifies formerly connected clone families
on `base` whose surviving stable members split into two or more disconnected
connected components on `head`.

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

Block identity is tracked strictly:

- If a `base` block has an explicit correspondence `{ base, head }`, it matches
  only that `head` block. Neither endpoint can implicitly collide with an
  unmapped block sharing the same coordinates on the other side.
- Otherwise, a block matches implicitly by identical normalized coordinates
  `(path, start, end)`.

Connectivity on `head` includes revision-specific (`head`-only) blocks so paths
through newly introduced blocks keep surviving members connected. Isolated
surviving members are included only when explicitly observed on `head` (via
`observedBlocks` or participation in `head.pairs`). Families with fewer than two
surviving members are treated as deletion or shrinking rather than a split.

Duplicate and reversed clone pairs collapse deterministically. Each affected
family emits one diagnostic containing `baseMemberCount`,
`survivingMemberCount`, `deletedMemberCount`, and `survivingGroups` ordered
canonically by normalized `(head, base)` coordinates. No severity, maintenance
cost, code excerpts, or arbitrary metadata are emitted.

Input bounds match existing evidence helpers: at most 2,000 clone pairs, 5,000
inventory files, 4,000 observed blocks per snapshot, and 4,000 explicit
correspondences. This internal offline helper does not run jscpd, parse raw
reports, infer block moves without caller-supplied correspondences, or wire into
package exports, execution, UI, or policy.
