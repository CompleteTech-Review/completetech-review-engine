# Backup exclusion coverage (RecoveryGuard)

`reviewBackupExclusionCoverage` performs an offline RecoveryGuard configuration
check over caller-normalized restic job observations and independently supplied
required source paths. It compares each `(hostId, path)` requirement against
explicit included directories and literal excluded subtrees within the same
host identity, classifying each source as `covered`, `excluded`, `disabled-only`,
`absent`, or `unknown`.

## Contract and semantics

- **Host identity**: Jobs are matched strictly within the same caller-supplied
  `hostId`. Jobs are identified by `(hostId, jobId)` (`hostId/jobId`), so the
  same `jobId` on different hosts represents distinct jobs and does not conflict.
- **Path segment boundaries**: Inclusion and exclusion checks compare POSIX path
  segments rather than raw string prefixes. `/srv/app` matches `/srv/app` and
  `/srv/app/data`, but does not match `/srv/app-data` or `/srv/app-tmp`.
- **Excluded required subtrees**: A literal exclusion affects a required source
  when the exclusion covers the required path (equal or ancestor) or excludes a
  subtree inside it (descendant).
- **Overlapping jobs**: Multiple jobs on the same host may cover the same source.
  If at least one unconflicted `enabled` job explicitly includes the required
  path with no affecting literal exclusion and no unresolved exclusion pattern,
  the source is `covered` even if another job excludes, disables, or has
  unresolved patterns for it. Other referencing jobs remain listed on the
  assessment.
- **Disabled jobs**: A source matched only by unconflicted `disabled` jobs is
  classified as `disabled-only` when inventory is complete and no uncertainty
  affects it. Unresolved exclusions on a disabled job do not introduce
  uncertainty because that job cannot provide coverage.
- **Uncertainty**:
  - `incomplete-inventory`: `inventoryComplete` is `false` and no enabled job
    fully covers the source.
  - `unresolved-exclusion-pattern`: a non-disabled job matching the source has
    an `{ kind: 'unresolved' }` exclusion entry and is not already completely
    excluded by a literal exclusion covering the full required path.
  - `unknown-job-status`: a job matching the source has `status: 'unknown'` and
    is not already completely excluded by a literal exclusion covering the full
    required path.
  - `conflicting-job-identity`: duplicate observations with the same
    `(hostId, jobId)` disagree on `status`, normalized `includes`, or normalized
    `excludes`. No winner is chosen.
- **Determinism and bounds**: At most 1,000 required sources, 1,000 jobs, 1,000
  includes per job, 1,000 excludes per job, and 10,000 total path references are
  accepted. Identifiers are bounded ASCII strings (max 128 characters). Paths
  must be normalized absolute POSIX paths (max 512 characters) without glob
  metacharacters, backslashes, control characters, `.` or `..` segments, or
  trailing slashes (except `/`). Malformed, duplicate-required, sparse, or
  oversized inputs throw a generic `invalid normalized input` error without
  echoing values. Extra properties are ignored and never copied to outputs.
  Outputs are deterministically sorted and inputs are never mutated.

## Evidence level and offline limits

All outputs carry `evidenceLevel: 'model_inferred'` and `agentId: 'recovery-guard'`.
Declared restic configuration coverage cannot demonstrate backup execution,
snapshot integrity, recoverability, or RPO compliance.

This module performs no filesystem reads, backup executions, restore drills, or
credential/secret inspection. Required source paths and host identities must be
supplied independently. Unresolved exclusion patterns (globs, variables, dynamic
exclude files) are represented explicitly as `{ kind: 'unresolved' }` and
reported as uncertainty rather than interpreted.

## Scope and open integration work

This helper is standalone under
`packages/evidence/src/backup-exclusion-coverage.ts` and is not wired to the
package root export, tool-pack sandbox, RecoveryGuard manifest, or UI. Pinning
restic versions in the Tier 0 sandbox, normalizing real backup configurations
with authenticated provenance, running CI integration, and confirming final
owner decisions on §6/§6A remain open work for their owners.
