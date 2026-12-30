# Backup retention headroom (RecoveryGuard)

`measureBackupRetentionHeadroom` tracks changes in remaining spare pgBackRest
retention margin across two revisions when declared retention still satisfies the
explicit objective. It is an internal evidence helper under
`packages/evidence/src/backup-retention-headroom.ts`; it is not exported from the
package entry point or wired to a UI.

## Comparison contract

- Both revisions are reviewed independently by `reviewBackupRetention`, keeping
  exact `(stanza, repository, kind)` scoping and full-count quantities separate
  from durations.
- Time quantities in `hour`, `day`, and `week` units are normalized to `hour` using
  exact integer arithmetic before comparison. Equivalent objectives (for example
  `1 week`, `7 day`, and `168 hour`) match; changed, added, or removed objectives
  and requirements whose normalized product exceeds safe integer range throw the
  generic `invalid normalized input` error.
- Declaration-only scopes without a matching requirement do not produce headroom
  entries.
- Each required scope is classified deterministically:
  - `shrinking`: both revisions are `sufficient` and spare headroom decreased.
    These entries are also listed in `shrinkingHeadroom`.
  - `expanded`: both revisions are `sufficient` and spare headroom increased.
  - `unchanged`: both revisions are `sufficient` and spare headroom is identical
    (including exact equality with `0` headroom).
  - `shortfall`: the after revision is a `shortfall` (actual shortfall already
    handled by `compareBackupRetention`).
  - `recovered`: the before revision was a `shortfall` and the after revision is
    `sufficient` (already handled by `compareBackupRetention`).
  - `unknown`: either revision is `unknown` (missing declaration, incomplete
    inventory, conflicting declarations, uncertain quantity, or uncertain unit).
- `beforeHeadroom`, `afterHeadroom`, and `headroomDelta` are reported only for
  sufficient sides; no negative or fabricated spare margin is emitted. Duplicate
  identical or unit-equivalent observations are merged with sorted source
  coordinates by `reviewBackupRetention`.
- Inputs are bounded by `reviewBackupRetention`, not mutated, and ordered
  deterministically by `(stanza, repository, kind)`.

Every report, entry, and nested assessment uses `model_inferred`. Headroom describes
supplied configuration declarations only: it does not establish that a backup ran,
that a restore succeeded, or that RPO or RTO objectives are met.
