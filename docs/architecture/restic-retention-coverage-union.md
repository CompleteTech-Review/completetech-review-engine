# Restic retention coverage union (RecoveryGuard)

`reviewResticRetentionCoverageUnion` performs an offline RecoveryGuard check
that evaluates whether caller-resolved retained restic snapshots still meet an
explicit minimum number of distinct recovery points when multiple retention
rules select overlapping snapshot sets.

## Offline contract

- **Grouping identity**: Every requirement and rule selection is scoped by the
  established `(repository, hostId, groupId)` identity. Two repositories sharing
  a host or two groups sharing a timestamp are assessed independently and never
  merged.
- **Stable snapshot ID unions**: Deduplication uses `snapshotId` within each
  `(repository, hostId, groupId)` scope. Optional ISO-8601 `timestamp` values are
  validated when present and never used to deduplicate or merge snapshots across
  IDs or groups.
- **Per-rule contributions and overlap accounting**: Each rule's deduplicated
  `snapshotIds`, `distinctCount`, optional `period`, and sorted source locations
  are preserved in `ruleContributions`. Shared snapshots selected by two or more
  rules are recorded in `sharedSnapshotIds` and counted once in `distinctCount`
  while `summedRuleCount` and `overlapCount` remain diagnostic fields.
- **Comparison statuses**:
  - `met`: Both `before` and `after` meet `minimumDistinctCount` (including
    exact equality).
  - `recovered`: `before` was below minimum and `after` meets it.
  - `newly-unmet`: `before` met the minimum and `after` falls below it,
    including when `summedRuleCount` is unchanged due to converging rules.
  - `worsened-deficit`: Both revisions were below minimum and the deficit grew.
  - `improved-deficit`: Both revisions were below minimum and the deficit shrank.
  - `unchanged-deficit`: Both revisions were below minimum with the same deficit.
  - `unknown`: Any uncertainty reason prevents a definitive verdict —
    `missing-requirement`, `incomplete-before-inventory`,
    `incomplete-after-inventory`, `incomplete-before-selection`,
    `incomplete-after-selection`, `unresolved-before-grouping`,
    `unresolved-after-grouping`, `conflicting-before-rule-period`, or
    `conflicting-after-rule-period`.
- **Findings**: `newly-unmet`, `worsened-deficit`, and `unknown` assessments are
  emitted in `findings` with `evidenceLevel: 'model_inferred'`, sorted
  uncertainty reasons, sorted deduplicated `{ file, line }` sources, and a
  summary noting when summed rule counts remained unchanged.
- **Bounds and validation**: At most 1,000 requirements, 1,000 selections per
  revision, 10,000 snapshot entries per revision, and 10,000 source references
  across the input are accepted. Identifiers are bounded ASCII strings (max 128
  characters). `minimumDistinctCount` must be a safe integer `>= 1`. Malformed,
  duplicate-required, sparse, or oversized inputs throw a generic
  `invalid normalized input` error without echoing input values. Inputs are
  never mutated and outputs are deterministically sorted.

## Evidence level and limits

Every report, assessment, and finding carries `evidenceLevel: 'model_inferred'`
and `agentId: 'recovery-guard'`.

Only caller-resolved rule memberships are evaluated. No restic command is
invoked, no data is pruned, no snapshot or repository is accessed, and meeting a
distinct snapshot count does not assert backup integrity, recoverability, or
restore success.

## Integration status

This helper is standalone under
`packages/evidence/src/restic-retention-coverage-union.ts` and is not wired to
the package root export, tool-pack sandbox, RecoveryGuard manifest, or UI. Live
snapshot resolution, authenticated provenance, and CI integration remain open
work.
