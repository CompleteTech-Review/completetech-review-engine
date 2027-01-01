# Velero backup and restore kind intersection (RecoveryGuard)

`assessVeleroBackupRestoreKindIntersection` checks whether each declared recovery
objective's required Kubernetes resource kinds survive the intersection of
caller-normalized Velero backup and restore selections against a finite source
inventory.

## Contract

- Canonical resource identity comprises `apiGroup` (empty string for the core
  API group), `kind`, `scope` (`namespaced` or `cluster`), and `namespace`
  (required for `namespaced`, forbidden for `cluster`). Identical kind names in
  separate API groups, different namespaces, or different scopes remain distinct.
- Each recovery objective declares a `clusterId`, unique `requiredKinds`, a
  `source` inventory (`complete`, `missing`, or `incomplete`), and zero or more
  named backup/restore pairs.
- Within an `explicit` selection, explicit exclusions subtract from explicit
  inclusions, and unlisted kinds are treated as `not-included`. Product defaults,
  wildcard expansion, label selectors, and Velero plugin behavior are never
  inferred.
- When the inventory is `complete` and both sides are `explicit`, a required
  kind present in the inventory and included by both sides survives. If omitted
  by backup, restore, or both, the assessment attributes the omission to
  `backup`, `restore`, or `both`.
- Missing or incomplete source inventories, required kinds absent from a complete
  inventory, and `uncertain` selectors remain `inconclusive` with explicit
  reasons. An uncertain selector on either side keeps the affected kind
  inconclusive rather than guessing attribution.
- An objective reports `covered` when at least one pair survives all required
  kinds (listing those `compatiblePairIds`, such as a compatible replacement
  backup), `inconclusive` when no pair survives and at least one pair is
  inconclusive (or no pairs are declared), and `omitted` otherwise.
- Inputs are bounded to 1,000 items per collection and 10,000 total resource
  references. Malformed, sparse, duplicate, scope-mismatched, or oversized inputs
  throw `invalid normalized input`. Outputs are deterministically sorted and
  caller inputs are not mutated.

## Evidence and limits

All reports and assessments carry `evidenceLevel: 'model_inferred'`. The helper
evaluates only caller-normalized offline declarations; it does not parse raw
manifests, authenticate provenance, infer plugin behavior, inspect live clusters,
or execute backups or restores.

## Integration status

The module is standalone and internal at
`packages/evidence/src/velero-backup-restore-kind-intersection.ts`. Package
exports, sandbox normalization, RecoveryGuard manifests, and UI are unchanged.
Authenticated inventory extraction and live restore verification require future
integration work.
