# ArchGuard CI finding projection

`projectArchGuardCiFindings` in `packages/evidence/src/archguard-ci-findings.ts`
bridges the single-rule `assessArchUnitEvidence` helper to a bounded list of
head-bound ArchGuard findings.

## Scope and boundaries

- Input findings are bounded to 2,000 entries with unique IDs and a `headSha`
  that must match `scope.headSha`.
- Finding-to-rule associations are supplied separately in `associations`
  (bounded to 2,000 entries). Fields carried on a finding object itself (such as
  `classname`, `name`, or `ruleName`) are never used to establish a trusted
  association.
- Report scope, tool provenance (`archunit`), tier (1 or 2), report count, and
  total test-case count are validated through `assessArchUnitEvidence` even when
  the snapshot is incomplete, empty, or contains no uniquely associated finding.
- Only a finding with exactly one association whose exact `(classname, name)`
  matches an unambiguous failing test in `assessArchUnitEvidence` may be
  promoted from `model_inferred` or `static_tool` to `test_reproduced`, and only
  when the caller-supplied `evidenceCeilings` map permits that level for the
  finding's architecture type. The caller must pass the same per-type ceilings
  as the ArchGuard policy; for example, `refactoring-recommendation` is capped
  at `model_inferred` and `unnecessary-coupling` at `static_tool`.
- Findings with `test_reproduced` or `runtime_verified` preserve their existing
  level. Findings with missing or conflicting associations (multiple entries for
  the same `findingId`, including duplicates) remain unchanged.
- Availability is exposed on `availability` (`available`, `absent`, or
  `unknown`) and stated plainly in both `card` and `summary`.

## Caller responsibilities

The trusted caller must:

1. Authorize `installationId`, `repositoryId`, and `headSha` before calling the
   projection.
2. Verify that each normalized ArchUnit JUnit report came from an admitted
   customer CI run compiled against that exact `headSha` and belongs to Tier 1
   or Tier 2.
3. Establish snapshot completeness (`complete: true` only when all relevant CI
   sources have been collected without gaps).
4. Supply independently verified finding-to-rule associations in `associations`,
   never deriving trust from finding text or test names alone.
5. Render the returned `card` and `summary` availability messages in the review
   output and keep promotion strictly offline (do not fetch Java bytecode/build
   artifacts or execute customer builds in the engine).

## Open dependencies

This helper does not change upload admission (SARIF-only upload admission is
separate), fetch Java artifacts, execute builds, or prove live CI execution.
Customer CI job provenance and approval remain owner decisions.
