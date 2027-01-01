# ArchUnit module rule move reconciliation

`reconcileArchUnitModuleRuleMoves` in
`packages/evidence/src/archunit-module-rule-move.ts` reconciles explicitly
supplied ArchUnit rule relocations across modules against separate trusted
`before` and `after` normalized JUnit report inventories.

## How it works

1. The caller provides separate trusted `before` and `after` sides, each with
   its own `scope` (`installationId`, `repositoryId`, `headSha`), `complete`
   flag, and normalized `reports` inventory.
2. The caller supplies bounded `links` (up to 200) with a stable `linkId` and
   caller-confirmed `before` and `after` rule identities (`module`, `classname`,
   `name`). Duplicate `linkId`, duplicate `before` identities, and duplicate
   `after` target identities fail closed with `NormalizationError('invalid_input')`.
3. Both inventories are validated up front through `assessArchUnitModuleEvidence`
   so stale report scope, invalid provenance, duplicate artifact references, and
   test-case size limits fail closed even when `links` is empty.
4. For each link (ordered deterministically by `linkId`), the helper calls
   `assessArchUnitModuleEvidence` for both `before` and `after`. When the rule
   identity changed, it also checks `before` against the `after` inventory as a
   diagnostic-only `priorRuleAtAfter` assessment.

## Evidence policy

- Prior (`before`) failures are strictly contextual (`priorMatched`,
  `prior_failure_contextual_only`).
- Only a verified current-head (`after`) match populates
  `currentEvidenceLevel: 'test_reproduced'`.
- If the old module still fails on the current head while the confirmed target
  rule passes, is missing, or is ambiguous, `currentEvidenceLevel` stays `null`,
  `remainsSupported` stays `false`, and diagnostics include
  `legacy_rule_still_failing_at_after`.
- Incomplete `before` inventories leave prior status unknown without blocking
  verified `after` evidence. Incomplete `after` inventories leave
  `currentEvidenceLevel` as `null` (`unknown_target_evidence`).

## Limits

This helper is internal to `packages/evidence/src/archunit-module-rule-move.ts`
and performs offline evaluation only. It does not execute Java, fetch CI
artifacts, infer renamed classes or tests, or modify package exports, upload
admission, or live execution. Customer CI provenance and live freshness remain
separate owner responsibilities.
