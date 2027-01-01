# Restic retention group splits (RecoveryGuard)

`reviewResticRetentionGroupSplits` performs an offline RecoveryGuard check on
caller-normalized restic grouping changes that split a formerly protected
snapshot group across multiple new groups.

## Contract

- **Exact scope matching**: Every group and retention declaration is scoped by
  exact `(repository, hostId, groupId)` identity. Source membership is scoped by
  exact `(repository, hostId, sourceId)` identity. Identical group or source
  names in different repositories or hosts never share coverage.
- **No name or duration inference**: Group IDs are opaque identifiers. Coverage
  is never inferred from shared prefixes, naming conventions, or calendar
  duration comparisons.
- **Split coverage check**: Each former member of a protected base group is
  tracked individually to its head group. If one child group remains protected
  and another child group lacks resolved applicable retention coverage, the
  former members in the uncovered child group are reported with their source,
  base group, child group, and policy `{ file, line }` locations.
- **Uncertainty handling**: Incomplete inventories, uncertain filter scopes,
  unknown retention coverage, conflicting declarations, and former members
  missing from the head inventory produce `unknown` assessments and findings
  rather than heuristic verdicts.
- **Status semantics**:
  - `unchanged`: All members remain in the same `(repository, hostId, groupId)`
    and retain protection.
  - `covered-split`: All members are mapped to protected head group(s) with no
    missing members or uncertainty.
  - `uncovered-split`: At least one former member is mapped to a head group that
    lacks applicable retention coverage in a complete inventory.
  - `unknown`: Coverage or membership cannot be determined conclusively.
  - `not-protected`: Base group was explicitly unprotected in a complete
    inventory; no finding is emitted.

## Input bounds and validation

Per inventory (`base` and `head`):

- Maximum groups: `1,000`
- Maximum explicit membership entries: `10,000`
- Maximum retention declarations: `1,000`
- Maximum identifier length: `128` ASCII characters matching
  `/^[A-Za-z0-9][A-Za-z0-9_.:@+-]{0,127}$/` (excludes URLs, slashes, and control
  characters)
- Maximum policy file path length: `256` relative path characters (leading `/`
  and `..` segments are rejected)
- Line numbers must be safe integers `>= 1`

Malformed, sparse, duplicate-group, duplicate-member, or oversized inputs throw
`invalid normalized input` without echoing caller values. Caller inputs are
never mutated, and all output arrays are deterministically sorted.

## Evidence level and limitations

- Every report, assessment, affected member, and finding carries
  `agentId: 'recovery-guard'` and `evidenceLevel: 'model_inferred'`.
- Inputs are trusted caller-normalized snapshots of grouping and policy state;
  source provenance is not authenticated.
- No restic or backup tool is invoked, no repository or snapshot is accessed,
  and no claim is made about backup execution, integrity, or restore success.
- This module is internal to `@ctr/evidence`
  (`packages/evidence/src/restic-retention-group-splits.ts`) and is not wired to
  the package root export, RecoveryGuard manifest, sandbox, or UI. Live
  configuration normalization and CI integration remain open work.
