# FrontendForge compiler project retry selection

`evaluateFrontendCompilerProjectRetries` is an internal offline selection step
that runs before `evaluateFrontendTscDiagnostics` when a CI matrix retries only a
subset of TypeScript projects.

## Selection contract

- The caller supplies the target `AnnotationScope` (`installationId`,
  `repositoryId`, `headSha`) and an explicit list of expected projects. Each
  expected project carries its trusted current `attemptId`, `configPath` and
  `pinnedVersion`.
- Reports are matched by exact `(installationId, repositoryId, headSha,
projectId, attemptId)` identity. Reused project names or attempt IDs from
  other scopes, and reports from non-current attempts, are ignored.
- Duplicate reports for the same current `(scope, projectId, attemptId)` are
  rejected as `NormalizationError('invalid_provenance')`. The selected report
  must match the expected `configPath`, `pinnedVersion` and `executedVersion`.
- Stale attempts may carry older compiler pins or configuration paths without
  blocking selection of a valid current attempt.
- Verified diagnostic links carry `scope`, `projectId`, `attemptId` and
  `diagnosticIndex`. Links from other scopes or non-current attempts are
  discarded before projection so a stale error at the same diagnostic index
  cannot upgrade a finding after a successful retry. Unverified links and links
  for unknown projects are rejected.
- Observations from unaffected projects are preserved when their selected
  attempts remain current.
- If an expected project has no report for its selected current attempt, a
  `missing` placeholder is passed to `evaluateFrontendTscDiagnostics` so the
  existing availability wording applies: unavailable when no selected project
  reports are available, or incomplete when other expected projects remain
  available.
- Partial execution remains marked incomplete and cannot raise findings.
- When no projects are expected, the existing no-evidence wording (`No CI
evidence available.` or `CI evidence available.`) is preserved on both card
  and summary.

## Non-goals and limits

This module is pure and internal to `@ctr/evidence`. It does not launch `tsc`,
authenticate CI runs, authorize trusted retry jobs, fetch artifacts, or infer
finding links from diagnostic messages.
