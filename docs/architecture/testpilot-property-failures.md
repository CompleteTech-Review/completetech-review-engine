# TestPilot property-based failure projection

Issue #603. `packages/review/src/testpilot-property-failures.ts` connects normalized,
bounded Hypothesis and fast-check property runs to `evaluateTestPilotCi` without
adding public exports, external services, or changes to evidence policy.

## Design

- **Binding and scope:** Every suite, run, case and attempt must share the snapshot's
  `installationId`, `repositoryId` and immutable 40-character lowercase hex `headSha`.
  Each property is identified by `(tool, suiteId, caseId)` rather than by generated
  examples or property name alone, so duplicate property names in different suites
  remain independent. Non-null `matchedFindingId` values must refer to a finding in
  the snapshot.
- **Evidence hygiene:** All input schemas are strict (`z.strictObject`), rejecting
  unlisted fields such as generated examples, counterexample payloads, seeds or
  exception text. The output retains only safe binding metadata, classifications and
  the `evaluateTestPilotCi` projection.
- **Outcome classification:** Only an attested `failed_confirmed` attempt from an
  attested run with `counterexampleConfirmed: true` is forwarded as a failed `test`
  record. Unattested failures are downgraded to contextual `skipped` records and
  cannot promote findings. `shrink_failed`, `passed`, `skipped`, `exhausted`,
  `interrupted` and `infrastructure_error` outcomes never promote.
- **Conflicts and reruns:** Identical duplicate attempt records are deduplicated.
  Conflicting records for the same `(tool, suiteId, runId, caseId, attempt)` or the
  same `(tool, suiteId, caseId, run.sequence, attempt)` throw `TypeError`. A higher
  run `sequence` or higher `attempt` supersedes an earlier failure, so a passing
  rerun prevents promotion.
- **Absence and policy:** Passing an empty `attempts` array forwards `evidence: []`
  to `evaluateTestPilotCi`, producing the existing plain empty-evidence message on
  both finding cards and the summary. Existing stronger levels (`runtime_verified`,
  `test_reproduced`) survive.

## Limits

This module is an offline projection over caller-supplied synthetic snapshots. It
does not execute Hypothesis or fast-check, ingest live artifacts, authenticate
producers, persist records or publish checks. Authoritative producer identity and
live ingestion remain open with the owner and platform maintainers.
