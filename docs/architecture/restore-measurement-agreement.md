# RecoveryGuard restore measurement agreement

`packages/review/test/restore-measurement-agreement.test.ts` pairs equivalent
inputs for `normalizeRestoreObjectiveEvidence` and
`normalizeRestoreDrillTimepoints`. Both receive the same review scope, finding,
recovery target and RTO/RPO thresholds. The first receives explicit integer
durations; the second receives timestamps that encode those durations.

The fixture corpus covers exact threshold equality, an RTO exceeded by one
millisecond, mixed seconds and milliseconds, an RTO met while RPO is exceeded,
missing measurements, an unverified isolation claim and a mismatched recovery
target. The test independently derives elapsed restore time and data loss time
from each timestamp pair, then checks the expected milliseconds, each
normalizer's objective decisions, and evidence promotion. A stale head is also
rejected by both contracts.

This establishes offline agreement for these paired synthetic cases: equality
is met, an exceedance is strict, RTO and RPO use their respective measurements,
and unavailable or untrusted/mismatched evidence does not promote the finding.
It does not run recovery exercises, select objectives, authenticate real
attestations, or establish live evidence intake.
