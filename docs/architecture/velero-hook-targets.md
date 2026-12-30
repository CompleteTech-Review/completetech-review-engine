# Velero hook targets

`reviewVeleroHookTargets` checks whether caller-normalized Velero backup hooks
still target containers present in a supplied workload snapshot. Matches use
explicit `namespace`, `kind`, `name`, `podTemplateId`, and `container`
identities within the caller's resolved hook selection.

## Statuses and uncertainty

- `matched`: the target workload identity is uniquely present and the explicit
  container name is listed in its pod template.
- `missing-container` (`container-not-in-complete-inventory`): reported only
  when the hook selection is resolved, the target container is explicit, the
  snapshot is complete, the workload identity is unique, and the workload's
  container list is complete.
- `missing-workload` (`workload-not-in-complete-inventory`): reported only
  when the snapshot is complete and the target workload identity is absent.
- `no-targets` (`empty-selection`): the hook selection resolved to an empty
  target list.
- `ambiguous`: separated for `ambiguous-selection`, `ambiguous-container`, and
  `duplicate-workload-identity` without picking a winner.
- `unresolved`: separated for `unresolved-selection` and
  `unresolved-default-container`. Product defaults are never inferred.
- `unknown`: separated for `incomplete-inventory` and `partial-workload-data`.

## Projection and bounds

Each assessment preserves the `schedule` reference, `hookName`, `source` file
and line, optional `target` and `container` identifiers, and `model_inferred`
evidence level. Extra hook fields such as command arguments and environment
data are discarded during projection and never appear in the report.

Inputs are bounded to 1,000 hooks, 1,000 workloads, 1,000 targets per hook,
1,000 containers per workload, 10,000 total container references, and 5,000
expanded hook-target assessments. Sparse arrays, malformed identifiers, and
oversized inputs throw `invalid normalized input`. Results are sorted
deterministically and inputs are not mutated.

## Scope

This module remains internal to `@ctr/evidence`; package exports, manifests,
and UI are unchanged. Selector parsing, command execution, live cluster access,
and restore drill evidence stay outside this check.
