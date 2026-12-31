# Offline clone family replication detection

`detectCloneFamilyReplication` compares two caller-normalized Tier 0 `jscpd`
clone snapshots (`base` and `head`) to identify existing clone families that
expand into genuinely new files on `head`, even when surviving blocks relocate
or shift line numbers.

## Design and semantics

- Families are reconstructed independently on `base` and `head` as undirected
  connected components over canonicalized, deduplicated `ClonePair` observations
  using an iterative disjoint-set union. Duplicate and reversed (mirrored) pairs
  collapse before graph construction, and code excerpts are never retained.
- Nontrivial `base` families contain at least two distinct blocks.
- Block correspondences (`blockCorrespondences`) and file correspondences
  (`fileCorrespondences`) supplied by the caller are validated against each
  snapshot's file inventory and carried forward strictly:
  - Unambiguous explicit correspondences prevent implicit fallback matching on
    either endpoint so unmapped blocks or files sharing an old path cannot
    collide with a moved block or renamed file.
  - Exact duplicate normalized correspondences collapse idempotently.
  - One-to-many or many-to-one correspondences are recorded as ambiguous rather
    than guessing a target.
- File counts are deduplicated per family: repeated blocks inside an existing
  file or a newly added file count that file once.
- Only unambiguously matched families (one `base` family matched to exactly one
  `head` component, with no other `base` family matching that same `head`
  component and no ambiguous block or file correspondence touching it) can emit
  a confirmed expansion in `expansions`.

## Non-expansion outcomes

Non-expansion cases are separated from confirmed expansion and never populate
`newFiles` or `expansions`:

- **Missing scan coverage**: If either snapshot or either file inventory is not
  marked `complete: true`, the helper returns `complete: false`,
  `reason: 'missing_scan_coverage'`, and empty `expansions` and `diagnostics`.
- **Mergers**: When two or more `base` families match the same `head`
  component, each emits `clone-family-merged`.
- **Splits**: When one `base` family matches two or more `head` components, it
  emits `clone-family-split`.
- **Ambiguous mappings**: When a family touches a one-to-many or many-to-one
  block or file correspondence, it emits `clone-family-ambiguous-mapping`.
- **Relocation or same-file repetition only**: If all `head` files are accounted
  for by the `base` family's carried-forward file set, no expansion or
  diagnostic is emitted.

## Provenance, evidence ceiling and bounds

Validation follows `clone-family-split.ts`:

- Both snapshots must carry trusted Tier 0 `jscpd` provenance with the same
  `toolVersion` and origin `executed`. Non-executed origins (`caller_claimed`,
  `model_inferred`), mismatched tool versions, and unknown origins are rejected
  with `NormalizationError`.
- Output emits `source: 'static_tool'` and `evidenceLevel: 'static_tool'`.
- Paths are validated as repository-relative POSIX paths (normalizing a single
  leading `./`), checked against their snapshot's inventory, and deduplicated
  within each inventory.
- Bounds: at most 2,000 clone pairs, 5,000 inventory files, 4,000 observed
  blocks per snapshot, 4,000 block correspondences, and 5,000 file
  correspondences. Sparse arrays and malformed records are rejected.

## Unsupported cases

- Does not run `jscpd`, parse raw tool reports, or infer block moves or file
  renames without caller-supplied correspondences.
- Does not assign severity, maintenance cost, or functional equivalence.
- Does not track families that disappear completely or have zero matched
  surviving blocks on `head`.
- Does not wire into package exports, runtime execution, UI, or policy gates.
