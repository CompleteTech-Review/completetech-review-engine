# Velero restore capacity fit (RecoveryGuard)

`reviewVeleroRestoreCapacityFit` compares declared minimum capacities for captured
backup volumes with target claims that an explicit Velero restore plan selects.
Source volume identity includes namespace, workload kind and name, volume name,
and optional source claim. A supplied mapping connects that identity to a target
claim identity, so namespace renames are represented without guessing. Different
workloads may map to one shared target claim; each declared minimum is checked
against that claim's declared capacity.

## Contract and bounds

- Byte counts are canonical nonnegative decimal strings, limited to 100 digits.
  Comparisons and shortfalls use `BigInt`, so there is no floating point rounding
  and values larger than JavaScript's safe integer range remain exact.
- `fits` means the target capacity is equal to or greater than the declared
  minimum. `undersized` means the explicitly selected target is smaller.
  `missing-source-data` means the capture explicitly says it did not capture the
  source volume, or a known captured inventory omits it.
- `unverified-mapping` covers unknown capture evidence, missing mappings, target
  claims absent from the supplied inventory, claims not explicitly selected by
  the restore plan, and inconsistent target claim capacity records.
  `conflicting-target-identity` means one source volume maps to multiple target
  claim identities. Neither status generates a capacity mismatch.
- The report's `mismatches` list contains only `undersized` model inferred
  configuration mismatches against declared minimum capacity. It does not infer
  used space from source requests or claim that source data will fit in practice.
- Every assessment retains deduplicated, sorted source and target references.
  Inputs are validated and not mutated; duplicate requirements are rejected.
  Each top-level collection is bounded to 1,000 entries and the aggregate of
  requirements, mappings and target claims to 10,000 references.

## Evidence and limits

All results are `model_inferred`: normalized backup capture, mapping, restore-plan
selection, and target capacity declarations are caller supplied and are not
verified against Velero or Kubernetes. A capacity match does not establish data
integrity, restore success, or recoverability. No backup or restore is run, and
the helper makes no disaster recovery readiness claim.

The helper is intentionally internal and standalone in
`packages/evidence/src/velero-restore-capacity-fit.ts`. It is not wired to package
exports, sandbox normalization, a RecoveryGuard manifest, or UI. Authenticated
capture and restore-plan normalization remain integration work.
