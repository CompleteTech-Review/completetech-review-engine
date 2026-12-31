# Restic filter and group alignment (RecoveryGuard)

`reviewResticFilterGroupAlignment` compares caller-normalized retention policy
filters with caller-normalized snapshot membership for the policy's exact
repository, policy identity, revision, and group. Membership is never joined
across repositories, policies, or policy versions.

## Matching and statuses

Host, path, and tag clauses are optional. When supplied, a clause must state
`any-exact`, `all-exact`, or `unknown` semantics. `any-exact` requires at least
one supplied value to equal the normalized member value; `all-exact` requires
every supplied value to equal a member value. Different dimensions intersect:
the member must satisfy every supplied clause. An unknown clause makes the
assessment unknown; no restic defaults, globbing, path normalization, or tag
interpretation are inferred. When any clause has unknown semantics, eligible
count and snapshot IDs are `null` because eligibility was not evaluated.
When membership is unresolved, group member count, eligible count, and eligible
snapshot IDs are `null`, and the assessment records `unresolved-membership` as
an uncertainty reason, alongside any other applicable reasons.

- `aligned`: resolved, complete inventory has at least the declared retention
  count of members satisfying all explicit clauses.
- `partial`: some members match, but fewer than the declared retention count.
- `filtered-empty`: the group has members, but none satisfy the filters. This
  makes a sufficient count visibly unable to select members after filtering.
- `empty-inventory`: complete, resolved membership has no members in the group.
- `unresolved-membership`: the caller could not resolve group membership.
- `unknown`: inventory is incomplete or at least one filter clause has unknown
  matching semantics.

Assessments and findings are deterministically sorted. Inputs are bounded to
1,000 policies, 1,000 group members, and 1,000 values per filter clause. Duplicate
policy identities `(repository, policyId, revision)` and duplicate member
identities `(repository, policyId, revision, groupId, snapshotId)` are rejected with a generic
`invalid normalized input` error.

## Evidence boundaries

All output is versioned `model_inferred` evidence over offline inputs. The
caller supplies normalized metadata, completeness, group membership, policy
revision, and matching semantics; the helper does not authenticate their
provenance. Comparing eligible member count with a policy's keep count is a
configuration alignment signal, not proof of retention behavior. The helper
does not access backups, inspect a repository, invoke restic, prune snapshots,
or infer retention defaults.

This is a standalone helper in
`packages/evidence/src/restic-filter-group-alignment.ts`; it is not wired to the
package root export, live normalizer, sandbox, RecoveryGuard manifest, or UI.
