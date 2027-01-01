# Restic policy host reach (RecoveryGuard)

`reviewResticPolicyHostReach` compares caller-normalized `base` and `head` backup
job and retention policy inventories to detect jobs that can still select their
source paths but lost coverage under an explicit host filter in a corresponding
retention policy.

## Matching and reconciliation

- Jobs are correlated across `base` and `head` strictly by `(repository, jobId)`,
  using the caller-supplied stable job ID rather than host or path.
- Policies are scoped strictly by `repository`; disjoint repositories never cover
  or exclude each other's jobs.
- Filter matching is delegated to `reviewResticFilterGroupAlignment`. For each
  policy with an explicit `host` clause, a second evaluation without the `host`
  clause distinguishes explicit host exclusion from non-host exclusions (`path`
  or `tags`).
- Multiple alternative matching policies are combined with OR semantics: a job is
  `covered` if at least one policy in its repository definitively matches it, even
  if another policy excludes its host or has unknown filter semantics.
- Policies without a `host` clause are unrestricted on host and continue to cover
  a job after a host rename or host-override change when other clauses still match.

## Drift classification

When a job is `covered` in `base` and still reports `sourceSelectable: true` in
`head`:

- `lost-host-coverage`: no policy in `head` covers the job, at least one policy
  explicitly excludes it by host, the policy inventory is complete, the job's
  recorded host is known, and no policy has unknown filter semantics.
- `unknown-host-metadata`: `recordedHost` is `null` in `head`, so host-filter
  coverage cannot be determined.
- `incomplete-policy-inventory`: `policyInventoryComplete` is `false` in `head`
  and no known policy covers the job.
- `unresolved-filter`: at least one policy in the repository has `unknown` filter
  semantics and no other policy definitively covers the job.

Jobs that become `source-not-selectable`, `non-host-excluded`, or
`no-matching-policy` are recorded in `assessments` without emitting a
`lost-host-coverage` finding.

## Evidence boundaries

All output is `model_inferred` configuration drift produced offline from bounded,
caller-normalized inputs (at most 1,000 jobs and 1,000 policies per inventory).
The helper does not invoke restic, inspect real repositories, change retention
settings, or predict snapshot deletion or successful recovery.

This module is internal at
`packages/evidence/src/restic-policy-host-reach.ts`; it is not exported from the
package root or wired into a live normalizer, sandbox, RecoveryGuard manifest, or
UI.
