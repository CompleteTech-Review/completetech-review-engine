# Restore timepoint attempt selection

`selectRestoreTimepointAttemptEvidence` in
`packages/review/src/restore-timepoint-attempt-selection.ts` selects caller-trusted
raw timepoint observations before delegating duration calculation and objective
comparison to `normalizeRestoreDrillTimepoints`.

## Input contract

- The caller supplies an explicit trusted drill ID list and selected `(drillId,
attemptId)` identity per supplied RTO or RPO objective.
- Each attempt record contains one complete raw observation. Its observation
  `drillId`, installation, repository and head must match the selected identity
  and current evidence scope. Its recovery target and fingerprint must match the
  requested target and finding. Timestamp pairs are never assembled from other
  attempts.
- If one attempt is selected for both objectives, its observation is passed once
  with both timestamp pairs. If different attempts are selected, each contributes
  only the timestamp pair for its selected objective.
- Missing or untrusted identities, missing records, conflicting duplicate
  records, and mismatched target, fingerprint or head leave that objective
  unresolved and make a complete snapshot unknown. Identical duplicate records
  are harmless. Isolation verification and elapsed time decisions remain the
  timepoint normalizer's responsibility.
- A selected record with a missing endpoint stays unavailable even when an older
  attempt has that endpoint. Exact objective equality meets the objective.

The precomputed duration selector remains a separate input path. This module
accepts raw caller-provided observations only; it does not authenticate sources,
establish the trusted drill list or selection, run restores, or provide live
GitHub/customer CI intake. Callers must establish those trust decisions before
using this offline projection.
