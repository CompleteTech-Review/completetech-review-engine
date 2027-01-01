# Helm PodDisruptionBudget eviction fit (internal)

`packages/evidence/src/helm-disruption-budget-fit.ts` provides an internal
offline comparator, `compareHelmDisruptionBudgetFit`, for detecting a
`PodDisruptionBudget` that newly prevents any voluntary eviction at the declared
replica count between two normalized Helm renders.

This module is internal to `@ctr/evidence` and is not re-exported from the
package entrypoint. It emits `static_tool` evidence only and never contacts a
cluster or infers live pod health.

## Scope

The first version restricts evaluation to:

- Complete base and head renders (`completeness: 'complete'`).
- Nonempty exact `selector.matchLabels` selectors without `matchExpressions`.
- One unambiguous `Deployment` or `StatefulSet` in the same namespace whose
  `podTemplateLabels` contain every selector entry.
- An explicit positive integer `replicas` count that is not marked dynamic.
- Exactly one valid `minAvailable` or `maxUnavailable` field (nonnegative safe
  integer or integer percentage in `0%`–`100%`).

## Rounding semantics

Both `minAvailable` and `maxUnavailable` percentage values use upward integer
rounding (`ceil((replicas * percent) / 100)`), matching Kubernetes
`PodDisruptionBudget` calculations without floating-point drift:

- For `minAvailable`, `allowedDisruptions = max(0, replicas - resolvedCount)`.
- For `maxUnavailable`, `allowedDisruptions = min(replicas, resolvedCount)`.
- Voluntary evictions are blocked when `allowedDisruptions === 0`.

A finding (`pdb-blocks-voluntary-eviction`) is emitted when a PDB is newly added
with `allowedDisruptions === 0`, or when a retained PDB transitions from
`allowedDisruptions > 0` in the base render to `allowedDisruptions === 0` in the
head render. Template paths and document indexes are preserved for both base and
head PDB and workload observations.

## Inconclusive conditions

The comparator returns `status: 'inconclusive'` with structured diagnostics when
it encounters:

- Incomplete or failed base or head renders (`render-unavailable`).
- Unsupported or empty selectors (`unsupported-selector`).
- Dynamic or omitted replica counts (`dynamic-replica-count`) or non-positive
  or invalid replica counts (`invalid-or-non-positive-replicas`).
- Conflicting (`conflicting-disruption-fields`), missing
  (`missing-disruption-field`), or invalid (`invalid-disruption-value`) budget
  fields.
- Zero matching workloads (`no-matching-workload`) or multiple matching
  workloads (`multiple-matching-workloads`).
- Duplicate PDB or workload identities (`ambiguous-pdb`, `ambiguous-workload`).

## Verification

Run only this suite with a single Vitest worker from the repository root:

```sh
pnpm --filter @ctr/evidence exec vitest run test/helm-disruption-budget-fit.test.ts --maxWorkers=1 --reporter=verbose
```

## Limits

This check inspects synthetic or pre-normalized Helm render observations only.
It does not execute `helm template`, parse raw YAML, evaluate
`matchExpressions`, resolve HPA-driven replica counts, or verify live cluster
readiness, eviction budgets, or node drain behavior.
