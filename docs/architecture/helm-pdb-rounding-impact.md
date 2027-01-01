# Offline Helm PDB rounding impact

`compareHelmPdbRoundingImpact` is an internal helper in
`packages/evidence/src/helm-pdb-rounding-impact.ts` (not re-exported from the
package entrypoint). It compares effective voluntary disruption allowances across
two caller-normalized rendered revisions (`before` and `after`) for explicitly
matched `policy/v1` `PodDisruptionBudget` resources and `apps/v1`
`Deployment`, `StatefulSet`, and `ReplicaSet` workloads.

## Matching and input bounds

- Both revisions must share the same chart identity (`name` and `version`).
- Each revision is bounded to `10000` total resources, `10000` label entries,
  and `10000` selector expressions/values. Template paths must be normalized
  repository-relative paths with no traversal segments, and `(templatePath,
documentIndex)` pairs must be unique within each revision.
- Malformed structural inputs throw `Error('invalid normalized input')` without
  emitting partial comparisons.
- Matching requires an explicit shared namespace on both budget and workload;
  no default namespace is inferred.
- Selectors support `matchLabels` and `matchExpressions` (`In`, `NotIn`,
  `Exists`, `DoesNotExist`). Missing, empty, or unsupported selectors emit
  `invalid-selector`.
- Only unique 1-to-1 `(budget, workload)` pairs are compared. Unmatched
  selectors (`budget-selector-unmatched`), selectors matching multiple workloads
  (`ambiguous-budget-selector`), workloads matched by multiple budgets
  (`ambiguous-workload-budgets`), and duplicate identities
  (`duplicate-resource-identity`) are reported as diagnostics and excluded from
  comparisons.

## Setting validation and rounding arithmetic

- Each matched budget must define exactly one of `minAvailable` or
  `maxUnavailable`. Neither produces `missing-budget-setting`; both produce
  `conflicting-budget-settings`.
- Supported settings are non-negative safe integers and integer percentage
  strings from `0%` to `100%` (no decimals, signs, or leading zeros). All other
  values, including fractional percentage strings such as `33.5%`, emit
  `unsupported-budget-setting`.
- Percentages use exact BigInt ceiling arithmetic matching Kubernetes
  `intstr.GetScaledValueFromIntOrPercent(..., roundUp = true)`:
  `ceil(desiredReplicas * percent / 100) = (BigInt(desiredReplicas) * BigInt(percent) + 99n) / 100n`.
- For `minAvailable`: `disruptionsAllowed = max(0, desiredReplicas - scaled)`
  and `minHealthyReplicas = min(desiredReplicas, scaled)`.
- For `maxUnavailable`: `disruptionsAllowed = min(desiredReplicas, scaled)`
  and `minHealthyReplicas = desiredReplicas - disruptionsAllowed`.
- `roundingApplied` marks percentage calculations with a non-zero remainder mod
  `100`.
- Zero desired replicas are valid and reported with `allowanceState:
'zero-replicas'` rather than `'all-desired'`.

## Comparison classifications and source references

Each comparison records `beforeSource` and `afterSource` (`templatePath` and
`documentIndex`) for both the budget and the workload, along with:

- `allowance-fell-to-zero` when effective allowance drops from `> 0` to `0`
- `allowance-reached-all-desired` when effective allowance reaches
  `desiredReplicas > 0` from below `desiredReplicas` (or from zero replicas)
- `allowance-decreased` / `allowance-increased` for other numeric changes
- `effective-allowance-unchanged` when settings or replicas changed without
  altering effective allowance (with `equivalentSetting: true` when only the
  setting representation changed)
- `unchanged` when neither setting nor desired replicas changed

`changeKind` distinguishes `setting-only`, `replica-only`,
`setting-and-replica`, and `unchanged`.

## Evidence limits

- If either render revision has completeness other than `'complete'`, the
  result status is `'inconclusive'` with no comparisons and a
  `render-unavailable` diagnostic.
- Missing (`undefined`/`null`) or invalid desired replicas emit
  `unavailable-desired-replicas` or `invalid-desired-replicas` and remain
  inconclusive.
- Every result and comparison carries
  `comparisonKind: 'static_configuration_comparison'`,
  `predictsLivePodHealth: false`, and `evidenceLevel`/`evidenceCeiling:
'static_tool'`.
- This helper does not execute Helm, parse YAML, contact Kubernetes, inspect
  cluster Autoscalers, or predict live pod readiness, node drains, or eviction
  success. Caller-supplied normalized inputs are not authenticated.
