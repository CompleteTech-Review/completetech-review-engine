# Restic retention duration comparison (RecoveryGuard)

`compareResticRetentionDuration` compares caller-normalized `keep-within`
declarations between two revisions against explicit minimum durations. Each
requirement identifies an exact repository, host, resolved group, and
caller-aligned reference point. Separate groups and reference points are never
combined.

## Comparison contract

- Only explicit `keep-within` durations are accepted as duration evidence. A
  count of daily or other snapshots cannot establish an uninterrupted window.
- Seconds, minutes, hours, days, and weeks convert to exact integer seconds.
  Months and years are calendar periods and remain uncertain rather than being
  approximated. Unsafe canonical values also remain uncertain.
- Matching declarations must have resolved grouping and known filter scope.
  Conflicts within either revision, unknown grouping, unknown filter scope, or
  incomplete inventories prevent a definitive result.
- A complete head inventory with no matching declaration reports a lost
  guaranteed window; a shorter head duration reports a shortened window.
  Findings include source locations from both revisions. A head window below
  the explicit minimum is a shortfall, including exact boundary equality as
  sufficient. When the minimum is met, the assessment is `shortened`,
  `unchanged`, or `improved` according to the change from the before window.
- Inputs are caller-normalized. This helper does not parse restic syntax,
  contact a repository, infer snapshot cadence, or make restore claims. Results
  carry `model_inferred` evidence only.

The implementation is standalone at
`packages/evidence/src/restic-retention-duration.ts`; it is not wired to the
package export, sandbox, RecoveryGuard manifest, or UI. Live normalization,
provenance, and integration remain open.
