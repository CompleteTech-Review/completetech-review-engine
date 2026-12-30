# Velero volume coverage (RecoveryGuard)

`reviewVeleroVolumeCoverage` checks caller-normalized Velero schedule and alternate
mechanism declarations against independently supplied required persistent volume
identities. It reports `covered`, `excluded`, `disabled-only`, `absent`, or `unknown`
for each required volume.

## Contract and supported subset

- A required volume is scoped by workload namespace, kind, name, volume name, and
  optional claim name. Names in different namespaces are distinct.
- If a declaration has the same workload and volume name but its optional claim
  name is missing or differs, the assessment stays unknown because the identities
  cannot be safely equated.
- Schedule workload selection describes whether the workload object definition is
  selected. It does not imply that data for any persistent volume is included.
- `volumeData` is the caller's effective, resolved inclusion result for volume data,
  whether provided through snapshots or filesystem backup. Explicit included and
  excluded volume identities are accepted. Unknown effective inclusion stays unknown;
  this helper does not interpret Velero defaults, inherited settings, globs, or
  selectors.
- A schedule covers data only when it is enabled, explicitly selects the workload,
  and explicitly includes the required volume. Explicit exclusion is reported as
  `excluded`. Disabled inclusion is `disabled-only`. Definitions without data
  inclusion do not count.
- An alternate mechanism (for example filesystem backup) counts only when the caller
  explicitly marks it enabled and explicitly includes the required volume. Unknown
  and disabled mechanisms cannot establish coverage.
- Multiple enabled mechanisms may cover the same volume. Conflicting observations
  sharing a schedule `(namespace, name)` identity are surfaced without choosing a
  winner. Equal duplicate declarations are treated as one identity.
- Incomplete inventory prevents an absent result. Unknown schedule selection,
  effective volume selection, enabled state, or conflicting declarations preserve
  uncertainty unless another explicit enabled mechanism establishes coverage.
- Inputs are bounded to 1,000 requirements, schedules, and alternate mechanisms;
  10,000 total normalized references; and 1,000 entries per selection. Identifiers
  are bounded ASCII strings. Malformed, sparse, duplicate-required, or oversized
  inputs throw a generic error. Outputs are deterministically sorted and inputs are
  not mutated.

## Evidence and limits

Every assessment and report uses `model_inferred` evidence. The result is a review of
configuration declarations only. It does not show that backups ran, volume data
exists in a backup, data is intact, recovery is possible, or an RPO is met. No
cluster was inspected, backup or restore was run, or storage credential accessed.
Source file and line references are caller supplied configuration locations.

## Integration status

This helper is standalone in `packages/evidence/src/velero-volume-coverage.ts` and
is not wired to package exports, a sandbox normalizer, RecoveryGuard manifest, or UI.
Pinned Tier 0 tooling, authenticated inventory provenance, live normalization, and
CI integration remain open for their respective owners. It does not satisfy the
separate baseline requirement to run pinned tools or prove that a baseline ran.
