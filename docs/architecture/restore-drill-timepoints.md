# Restore drill timepoint normalization

`normalizeRestoreDrillTimepoints` in
`packages/review/src/restore-drill-timepoints.ts` derives RecoveryGuard restore
measurements from timestamp observations supplied by an authorized caller.

## Measurements and bindings

- Restore time is `serviceRestoredAt - startedAt`. Data loss time is
  `recoveryReferenceAt - latestRecoveredDataAt`. These calculations remain
  separate and use integer milliseconds; missing or reversed timestamp pairs
  remain unavailable.
- Each observation carries one `drillId`, scope, recovery target, finding
  fingerprint, timestamps and source. Timepoints are never joined across
  observations.
- An observation can reproduce a finding only when it is completed, matches
  the requested target, finding and exact head, has an isolation attestation
  marked verified with the same drill, target, fingerprint and head, and
  exceeds the corresponding supplied RTO or RPO objective.
- RTO compares only elapsed restore time; RPO compares only data loss time.
  Equality meets the objective. Missing measurements and omitted objectives
  remain unavailable. Millisecond conversion rejects unsafe integer values.
- The result delegates evidence level and CI availability to the existing
  `evaluateRecoveryGuardEvidence` projection. Complete empty snapshots plainly
  report no CI evidence; incomplete snapshots report availability as unknown.

## Boundary

This is an offline normalizer, not an intake or authentication service. The
caller must establish source provenance and the independent isolation
attestation before supplying observations. It does not run restores, set
recovery objectives, or establish a live CI integration. Owner approval for
customer-authorized evidence disclosure and live intake remains open under
#591 and its dependencies.
