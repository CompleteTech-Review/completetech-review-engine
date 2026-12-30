# Platform matrix coverage

`assessPlatformMatrixCoverage` binds normalized Playwright browser project results
to a caller-supplied expected project matrix and independent test-to-finding
associations before invoking `assessPlatformScoutEvidence`.

## What it enforces

- **Scope binding**: `installationId`, `repositoryId`, and `headSha` must match
  across the scope, finding, every association, and every result. Any mismatch
  throws before `assessPlatformScoutEvidence` is invoked.
- **Matrix binding**: callers supply a non-empty list of distinct expected project
  identifiers. Projects outside `expectedProjects` are recorded under
  `unexpectedProjects` and cannot affect evidence promotion or matrix coverage.
- **Project coverage tracking**:
  - `executedProjects`: expected projects with at least one verified `test` result
    that did not only report `skipped`.
  - `missingProjects`: expected projects with no verified `test` results.
  - `skippedProjects`: expected projects whose verified `test` results were all
    `skipped`.
  - Missing and skipped projects are tracked separately. If either list is
    non-empty (or if the caller passed `complete: false`), the effective
    completeness passed to `assessPlatformScoutEvidence` is `false` so the
    incomplete wording is retained.
- **Independent test-to-finding association**: results are matched strictly by
  `(project, testId)` against verified associations. Test titles are never used
  for matching or deduplication, so two projects sharing the same test title (or
  even the same `testId`) remain isolated. Only associations for the requested
  finding generate evidence, keeping the projection within the result limit.
- **Verified test evidence only**: generic failed builds (`kind: 'build'`) and
  unverified results (`verified: false`) are ignored and counted in
  `ignoredBuildFailures` and `ignoredUnverifiedResults`. Only verified `test`
  evidence is passed to `assessPlatformScoutEvidence` as `source: 'test'` and
  `evidenceLevel: 'test_reproduced'`; this helper never emits `runtime_verified`.
- **Repeated results**: repeated verified test results for the same
  `(project, testId)` are summarized in `repeatedResults`. Consistent repeats
  preserve the outcome and distinct `evidenceRef` values; conflicting statuses
  (for example `failed` then `passed`) are treated as `inconclusive`.

## Trust assumptions

This is an offline projection using synthetic or already-normalized data; it does
not launch browsers or contact CI. The caller must independently:

- authorize access to the installation, repository, and head commit;
- verify provenance and authenticity of the CI artifacts and current head SHA;
- establish the expected browser project matrix for the repository;
- verify that each `(project, testId)` to `findingId` association is genuine;
- confirm snapshot completeness beyond the observed project coverage.

Matching identifiers or claims inside a report do not establish trust or
authenticity. See [PlatformScout CI evidence](platformscout-ci-evidence.md) for
the underlying assessment contract.
