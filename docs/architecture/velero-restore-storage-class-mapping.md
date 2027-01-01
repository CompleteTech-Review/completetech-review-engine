# Velero restore storage class remapping

`reviewVeleroRestoreStorageClassMapping` compares caller-normalized baseline and
current restore configuration snapshots. Each snapshot supplies required claims,
explicit source-to-destination storage class mappings, and a separately inventoried
set of target cluster class names.

## Comparison rules

- Claim identity is `(targetId, namespace, name)`. Claims in different targets remain
  distinct even when namespace, claim name, and storage class names match.
- A regression assessment is produced only when the same claim identity has the same
  source class in both snapshots. The source class represents the selected backup
  claim's class; changing it makes the comparison inapplicable.
- One explicit mapping for a source class overrides the unchanged source class name.
  The resulting destination resolves only when that name appears in the same target's
  supplied class inventory. Multiple distinct destinations for one target and source
  are a conflict; no winner is selected. Different source classes may map to the same
  existing destination.
- A previously resolved claim with a destination absent from a complete current
  inventory is reported as a configuration risk. Missing destinations in incomplete
  inventories, absent inventories, unknown source classes, and unresolved defaults
  remain unknown or unresolved rather than clean.
- Inputs are bounded to 1,000 claims, mappings, inventories, and class names per
  inventory, with 10,000 normalized references per snapshot. Identifiers are bounded
  ASCII strings; duplicate claim identities and duplicate target inventories are
  rejected. Assessments are sorted deterministically and input objects are not changed.

## Evidence and limits

All report and assessment evidence is `model_inferred`. This check reports
configuration risk only. It does not inspect credentials, authenticate inventory or
claim provenance, run a restore, or establish restore failure, data loss, or
recoverability. Default source classes must be resolved by the caller; the helper does
not infer cluster defaults. Runtime wiring, authenticated collection, and live restore
validation remain out of scope.
