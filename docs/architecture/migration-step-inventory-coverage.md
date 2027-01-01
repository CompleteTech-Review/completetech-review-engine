# DataGuard migration step inventory coverage

`assessMigrationStepInventoryCoverage` is an offline wrapper over
`assessMigrationStepRetryEvidence`. It closes the gap between complete retry
chains for represented groups and complete coverage of the expected migration
step inventory for an admitted head.

The caller supplies:

- `scope` (`installationId`, `repositoryId`, `headSha`) for the admitted head.
- `finding` bound to the same `headSha`.
- `complete`, reflecting the caller's own snapshot completeness flag.
- `expected`, an independently supplied roster of `{ installationId, repositoryId, headSha, runId, migrationId, stepKey }` entries for the admitted head.
- `attempts`, caller-normalized migration step retry records.

The wrapper enforces:

- Scope agreement across `scope`, `finding`, every `expected` entry, and every `attempt` row.
- Unique `(runId, migrationId, stepKey)` entries in `expected`.
- Every observed attempt group belongs to `expected`; unexpected groups are rejected.
- Any expected `(runId, migrationId, stepKey)` absent from `attempts` is recorded in `missingSteps` (deterministically sorted) and forces the delegated `complete` flag to `false`, even when every observed retry chain is complete.

Terminal attempt selection, retry-chain validation, finding matching,
incomplete-versus-empty messaging, and evidence-level promotion rules remain
delegated to `assessMigrationStepRetryEvidence` (and through it to
`assessDataGuardMigrationOutcomes` and `assessDataGuardEvidence`). Migration
evidence cannot exceed `test_reproduced` and cannot establish `runtime_verified`.

## Offline boundary

This helper does not execute SQL, connect to databases, discover migrations or
steps omitted from the supplied `expected` roster, authenticate scope or
attestations, verify execution outcomes, or establish finding-to-step links.
The caller must independently authenticate the admitted head scope, supply a
complete and authoritative expected roster, and attest the attempt inventory and
terminal attempts. Tests use synthetic observations only.
