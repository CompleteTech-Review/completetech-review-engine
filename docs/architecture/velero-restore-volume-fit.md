# Velero restore volume fit (RecoveryGuard)

`reviewVeleroRestoreVolumeFit` compares each explicitly required persistent volume
with caller-normalized data for one selected backup and the proposed restore's
explicit volume selection. Backup identity is namespace and name. Inventory from
other backups is never merged into the selected backup's result.

## Contract

- Volume identity reuses workload namespace, kind, name, volume name, and optional
  claim name. Names in different namespaces remain distinct. A same workload and
  volume with a different or missing claim identity stays unknown.
- A backup records workload object metadata separately from actual captured volume
  data. Metadata alone never establishes that persistent volume data was captured.
- Capture status is `known` or `unknown`. A known selected backup lacking required
  volume data reports `missing-source-data`; unknown capture status or an absent
  selected backup reports `unknown`.
- An explicit restore selection distinguishes included and excluded volumes. A
  required source volume omitted from the explicit selection or explicitly excluded
  reports `excluded-by-restore`. A complete source and included selection reports
  `fits`. Unknown selection or uncertain identity reports `unknown`.
- Source absence takes precedence over a restore exclusion, keeping missing source
  data distinct from data filtered by selection.
- The comparison is bounded to 1,000 requirements, backups, and references per
  inventory/selection collection, and 10,000 total references. Inputs are validated,
  duplicate requirements and contradictory include/exclude entries are rejected,
  outputs are deterministically sorted, and inputs are not mutated.

## Evidence and limits

Results use `model_inferred` evidence because this deterministic comparison accepts
caller-normalized inputs without authenticating the inventory or restore selection. It does not prove backup
execution or data integrity, run a restore, or claim recoverability. No sandbox
integration or live Velero inspection was available. Storage class remapping and
schedule configuration remain separate concerns.

## Integration status

The helper is internal and standalone in
`packages/evidence/src/velero-restore-volume-fit.ts`; it is not wired to package
exports, sandbox normalization, a RecoveryGuard manifest, or UI. Authenticated
capture normalization and restore validation through sandbox integration remain
unverified and require that integration work.
