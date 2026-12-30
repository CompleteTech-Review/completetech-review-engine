# Restic retained snapshot buckets (RecoveryGuard)

`compareResticRetentionBuckets` compares caller-provided keep decisions for the
same snapshot inventory across `base` and `head` retention policy revisions. It
groups snapshots by repository and stable backup group, then counts retained
snapshots in each caller-required recovery window. Window boundaries are
inclusive, so one snapshot may contribute to overlapping windows.

## Supported input

- Snapshots have an opaque repository label, stable `groupId`, `snapshotId`, and
  UTC ISO 8601 timestamp. Snapshot identity is `(repository, snapshotId)`;
  duplicate identities are rejected as ambiguous. Equal snapshot IDs in
  different repositories are independent.
- The caller supplies a boolean keep decision for a snapshot and each revision.
  Decisions are never derived from policy counts. Duplicate decisions or
  decisions for snapshots outside the shared inventory are rejected.
- Each recovery window names one repository, group, and caller-defined window
  ID, with inclusive UTC start and end timestamps. Duplicate windows and
  reversed or malformed ranges are rejected.
- The input accepts at most 1,000 snapshots, decisions, and windows. Arrays must
  be dense; identifiers are bounded ASCII labels. Invalid input throws the
  generic `invalid normalized input` error without echoing values.
- Results are deterministically sorted. Missing decisions or a globally
  incomplete inventory produce `unknown`, with observed surviving counts still
  reported. A complete window is `lost-last-retained-snapshot` only when base
  retained at least one snapshot and head retains none; otherwise it is
  `covered`.

## Evidence and limits

Reports use `model_inferred` evidence. This comparison describes only the
caller-provided timestamps and keep decisions. It does not inspect backup
contents, execute pruning, infer keep decisions from retention counts, or claim
that a retained snapshot is restorable. No restic command or live system is
used.

The helper is internal and deterministic. Live normalization, authenticated
provenance, integration with RecoveryGuard, and restore validation remain open.
