# Backup destination coverage (RecoveryGuard)

`reviewBackupDestinationCoverage` compares caller-normalized restic jobs with
independently supplied required host/path pairs and opaque repository identities.
It reuses `reviewBackupExclusionCoverage` separately for each repository. A
source may be covered somewhere while missing from one or more specifically
required repositories; each repository retains its own `covered`, `excluded`,
`disabled-only`, `absent`, or `unknown` classification.

## Contract and semantics

- **Caller-declared destinations**: `requiredRepositoryIds` states exactly which
  destinations are required. The helper does not infer a copy count or
  redundancy policy. IDs are bounded opaque identifiers, not repository URLs.
- **Independent copies**: Jobs are grouped by repository identity before source
  review. Multiple schedules for the same repository remain one destination,
  regardless of how many jobs cover a source.
- **Source coverage**: Each required `(hostId, path)` is evaluated with the
  existing restic exclusion rules in every required repository. `coveredSomewhere`
  indicates at least one destination classified `covered`; the
  `missingRequiredRepositories` list names required destinations that are not
  covered. Destination details preserve exclusion, disabled, absent, and
  uncertainty states.
- **Missing metadata**: A job without `repositoryId` is counted but cannot be
  attributed to a destination. If no required destination covers a source,
  this metadata gap makes the aggregate status `unknown`. It never supplies
  coverage to a repository.
- **Inventory uncertainty**: Incomplete inventory flows through the existing
  source review at every repository. No uncovered destination is presented as
  a definite absence when its inventory is incomplete.
- **Bounds and determinism**: At most 1,000 sources, required repositories,
  and jobs are accepted, with at most 10,000 source/repository comparisons.
  Repository IDs use the existing bounded ASCII identifier shape. Existing
  source and job validation, path reference bounds, deterministic ordering,
  and generic validation errors are preserved. Inputs are not mutated and
  extra job properties are not copied to output.

## Evidence limits

Outputs are `model_inferred` configuration observations. The helper runs no
backup command, reads no files, and does not inspect or retain repository URLs,
credentials, or secrets. Declared coverage does not demonstrate that a backup
ran, that a snapshot is intact, or that restoration will succeed.

This helper is standalone and does not imply live restic integration, restore
verification, or an owner-approved redundancy policy.
