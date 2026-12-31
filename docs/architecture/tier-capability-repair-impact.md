# Tier capability repair impact

`compareTierCapabilityRepairImpact` compares two offline
`diagnosePinnedTierCapabilities` runs for the same pinned tier readback,
requirements and vendor independence pairs, varying only the alias inventory
before and after repair.

Each diagnostic gap is matched by exact gap code (`missing-alias` or
`missing-capability`), tier, primary or fallback position (including fallback
index), exact `tierInventoryKey`, model ID, model version and capability. Gaps
are partitioned deterministically into:

- `cleared`: present before repair and absent after repair.
- `persisting`: present both before and after repair.
- `introduced`: absent before repair and present after repair (for example,
  adding a missing alias that reveals a missing capability such as `streaming`).

The result preserves both `before` and `after` validation outcomes (`valid` and
optional `validationError: 'validation-failed'`) from the underlying validator.
A failure outside the reportable gap vocabulary—such as an unchanged
independence failure, identity mismatch or malformed input—therefore remains
explicit even when `persisting` and `introduced` are empty.

This is an internal pure comparison. It does not resolve live models, activate
routing, choose vendors, change the validator or alter package exports.
