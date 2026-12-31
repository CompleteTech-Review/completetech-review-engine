# Velero restore hook budget

`assessVeleroRestoreHookBudgets` compares caller-normalized hook timeout bounds
with an explicit restore deadline for each restored workload. The helper lives in
`packages/evidence/src/velero-restore-hook-budget.ts` and is intentionally private;
it is not exported from a package barrel or connected to runtime activation.

## Comparison contract

- Every workload supplies its identity, scope resolution state, explicit deadline
  in milliseconds, and ordered hook groups. Workloads are reported in stable
  identity order. Duplicate workload identities are invalid.
- Sequential groups consume one shared allowance in their supplied array order;
  hooks consume it in their supplied order. Hook names are labels, so repeated
  names remain separate declarations and are never merged or reordered.
- A total exactly equal to the deadline is `within-budget`. The first hook that
  makes the cumulative declared upper bound exceed the deadline is reported with
  the allowance remaining immediately before that hook, its timeout and source.
  An overrun is a possible deadline overrun from declarations, not an observed
  restore failure.
- Missing timeout values, parallel scheduling, and unresolved workload scope
  yield `unknown` with explicit uncertainty reasons. A parallel group is not
  approximated as sequential. Empty sequential groups contribute zero.
- Durations and deadlines are non-negative safe integer milliseconds. Sums use
  integer arithmetic and a sum beyond the safe integer range is unknown rather
  than rounded. Hook source file and line coordinates are validated and copied
  into the first-overrun result. Malformed inputs throw the generic
  `invalid normalized input` error. Workloads are limited to 1,000 and hooks to
  10,000; input arrays must be dense.
- Results carry `static_tool` evidence and an explicit false value for observed
  restore failure. The helper runs no hook and makes no external call.

The caller is responsible for normalizing hook timeouts, proving workload scope,
selecting the deadline and establishing source provenance. This helper does not
infer platform defaults, hook execution order beyond the supplied arrays, actual
restore behavior, or whether a restore succeeded or failed. Missing durations,
parallel scheduling, and unresolved scope remain unresolved here.
