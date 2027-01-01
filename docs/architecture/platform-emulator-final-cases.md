# PlatformScout final emulator attempt selection

`assessPlatformEmulatorFinalCases` resolves emulator test retries before calling
`assessPlatformEmulatorCases`. It accepts an independently verified roster of final
attempts keyed by the exact `(platform, version, deviceProfile, suite, caseId)`
combination and passes only the selected test attempt for each key (along with
scope-checked build results so `ignoredBuildFailures` stays accurate).

## Guarantees and diagnostics

- **Scope checked before filtering:** The finding, every association, every roster
  entry, and every candidate result—including discarded retry attempts—must match
  `installationId`, `repositoryId`, and `headSha`. Any mismatch throws immediately.
- **Deterministic deduplication:** Identical duplicate candidate rows for the same
  selected `(caseKey, attemptId)` collapse to one selected result. Conflicting
  duplicates (differing kind, status, verified flag, or evidence reference) are
  not promoted, leak no evidence references, and are reported in
  `conflictingDuplicateAttempts`.
- **Roster integrity:** Duplicate roster entries that disagree on `attemptId` or
  `verified` are recorded in `conflictingRosterCases`. Unverified roster entries
  are recorded in `unverifiedSelectedAttempts`. Selected attempts absent from the
  candidate list are recorded in `missingSelectedAttempts`.
- **Unknown availability preserved:** When `rosterComplete` is `false` or any
  selected attempt is missing, unverified, or conflicting, the effective
  completeness passed to `assessPlatformEmulatorCases` is `false`, so availability
  remains unknown/incomplete and no unverified or discarded evidence reference is
  exposed.
- **Bounded inputs:** All arrays and strings are bounded by strict Zod schemas, and
  all diagnostic arrays are deterministically sorted.

## Limits

This module is internal to `packages/review/src/platform-emulator-final-cases.ts`
and does not alter package exports or live execution. It performs no emulator
sessions, no source authentication, and no network access. Callers must
independently establish authorization, provenance, retry roster authority, target
identities, suite/case-to-finding associations, and completeness. Live source
adapters, association authority, and review card delivery remain outside this
offline helper.
