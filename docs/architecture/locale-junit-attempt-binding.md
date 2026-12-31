# LocaleGuard JUnit attempt binding

`assessLocaleJunitEvidence` is a private offline adapter in
`packages/review/src/locale-junit-attempt-binding.ts`. It connects normalized
Playwright JUnit test cases to the existing `assessLocaleRerunEvidence` helper
without changing public package exports, XML parsing, upload routes, live browser
execution, or package dependencies.

## Input contract

The adapter accepts a narrow structural representation compatible with
`NormalizedTestCase` from `@ctr/evidence` (requiring only `status`), alongside:

- Trusted `scope` (`installationId`, `repositoryId`, `headSha`) and `finding`.
- `reports`, each with a unique `reportId`, scope, Playwright `tool`
  (`playwright-pseudolocalization` or `playwright-rtl-tests`), `locale`,
  `direction`, and `testCases`.
- Explicit `caseLinks` mapping `(reportId, caseIndex)` to an attempt identity
  `(caseId, tool, locale, direction, attemptId)` and an optional
  `reproductionConfirmed` boolean.
- `associations` (restricted to `source: 'test'`) and scoped `attempts`
  inventories.

Report titles (`name`), class names (`classname`), failure messages (`message`),
paths, and line numbers are never inspected by the matching logic.

## Validation and translation

1. Every report, case link, association, attempt, and finding must match the
   review `scope` (`installationId`, `repositoryId`, `headSha`).
2. Report IDs must be unique, total normalized cases must not exceed 2,000, and
   each link must reference an existing report, an in-bounds `caseIndex`, a
   matching `(tool, locale, direction)` target, and an existing attempt.
3. Conflicting links (duplicate `(reportId, caseIndex)` or duplicate
   `(caseId, tool, locale, direction, attemptId)`) are rejected.
4. Case status translation:
   - `failed` with `reproductionConfirmed: true` becomes `reproduced`.
   - `failed` without independent confirmation becomes `inconclusive`.
   - `passed` becomes `passed` (so a passing rerun overrides an earlier failure).
   - `skipped` and `error` become `inconclusive`.
5. Association `source` is restricted to `'test'`; JUnit alone can never confer
   `runtime_verified`.
6. Final attempt selection, evidence ceilings, and card/summary wording are
   delegated to `assessLocaleRerunEvidence`.

## Caller responsibilities

Callers must authenticate and authorize report provenance and scope, perform
bounded XML normalization, verify that each `(reportId, caseIndex)` link and
finding association is valid, independently confirm that a failed test
reproduces the finding before setting `reproductionConfirmed: true`, and supply
an accurate `complete` flag and current-head attempt inventory. Live CI intake,
upload routes, and browser execution remain out of scope.
