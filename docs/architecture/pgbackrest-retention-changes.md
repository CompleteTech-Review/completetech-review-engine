# pgBackRest retention changes (RecoveryGuard)

`compareBackupRetention` compares the result of reviewing normalized pgBackRest
declarations in two revisions. It is an internal evidence helper under
`packages/evidence/src/pgbackrest-retention-changes.ts`; it is not exported from the
package entry point or wired to a UI.

Both revisions must use the same explicit recovery requirements, including each
requirement's quantity and unit. The helper rejects mismatched requirements with the
generic `invalid normalized input` error. Each side is reviewed independently by
`reviewBackupRetention`, so stanza, repository, and retention kind must match exactly.
Time comparisons use the underlying reviewer's hour normalization. Counts are never
converted to durations. Declaration-only scopes that have no supplied requirement do
not create comparison transitions.

The report separates transitions for required scopes:

- `newlyUnmet` contains scopes now assessed as a shortfall when they were not
  previously a shortfall.
- `persistentShortfalls` contains scopes assessed as shortfalls on both revisions.
- `recoveredCoverage` contains scopes that moved from shortfall to sufficient.
- `newlyUnknown` contains scopes that moved from sufficient or shortfall to unknown.

Every transition preserves both complete assessments, including each side's evidence
level, uncertainty reasons, quantities when known, and declaration source locations.
An incomplete inventory, a missing repository declaration, uncertain input, or
conflicting declarations stays unknown and cannot count as sufficient. A transition
from unknown to sufficient is not listed in these four change categories.

Reports are `model_inferred`. This is a comparison of supplied configuration
observations only: it cannot establish that a backup succeeded, that a restore will
succeed, or that a recovery objective is met in practice. Requirements are caller
supplied; this helper does not choose retention objectives or infer product defaults.
Configuration parsing, authenticated provenance, backup execution, and restore
verification remain outside this helper.
