# Admitted coverage report readback

`apps/api/test/admitted-coverage-readback.test.ts` exercises both coverage
branches (`lcov` and `cobertura-xml`) of `createAdmittedEvidenceReportAdapter`
through the real local `createEvidenceRuntime`, using the same in-memory
metadata store, object store and wrapping-key fixtures as
`apps/api/test/admitted-evidence-report.test.ts`.

Previously, `admitted-evidence-report.test.ts` exercised stored JUnit and JSON
evidence through the adapter, while `packages/evidence/test/coverage-format-equivalence.test.ts`
tested LCOV and Cobertura equivalence only at the pure `normalizeCoverage`
layer. This test closes the gap across the adapter and local encrypted runtime
boundary.

## What is verified

- Equivalent nonempty LCOV and Cobertura XML reports carrying a trusted
  `repositoryRoot` (`/ci/worktree`), mixed absolute/relative file paths, and
  disjoint changed ranges (`src/a.ts` plus an omitted `src/omitted.ts` and an
  unchanged `src/unchanged.ts`) are ingested under independent artifact IDs.
- Both artifacts finalize as `ready` at the bound `headSha` under distinct
  object keys and are read back through `issueDownload` and `download`.
- The downloaded normalized payloads retain their respective `format` values
  (`lcov` and `cobertura-xml`) while agreeing on `source`, `evidenceLevel`,
  `tier`, `tool`, changed-line summary counts, file identities, and covered,
  uncovered and not-instrumented ranges.
- Rejected attempts fail with no metadata row or object created, and cannot
  alter a previously stored coverage artifact (whether targeting a new artifact
  ID or the stored artifact ID):
  - wrong `repository` (rejected before `runtime.ingest`),
  - stale `changedFilesHeadSha` (rejected before `runtime.ingest`),
  - duplicate selection (rejected before `runtime.ingest`),
  - contradictory selected format (Cobertura bytes selected as `lcov`, and LCOV
    bytes selected as `cobertura-xml`, rejected during normalization and
    surfaced as `EvidenceRuntimeError` with reason `invalid`),
  - invalid LCOV (`LF`/`LH`) and Cobertura (`lines-valid`/`lines-covered`/
    `line-rate`) totals (rejected during normalization and surfaced as
    `EvidenceRuntimeError` with reason `invalid`).

## Scope and open items

This test covers the offline local adapter and evidence runtime seam only. It
does not change `/evidence/uploads`, any HTTP contract, the companion Action
runner, or OIDC authentication. Authoritative selection sources, changed-file
computation, non-SARIF HTTP upload contracts, and live storage/OIDC integration
remain open owner and deployment work.
