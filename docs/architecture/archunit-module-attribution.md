# ArchUnit module attribution

`assessArchUnitModuleEvidence` in
`packages/evidence/src/archunit-module-attribution.ts` disambiguates normalized
ArchUnit JUnit reports from multi-module builds when two modules share the same
test `classname` and `name`.

## How it works

1. The caller provides the authorized `scope` (`installationId`, `repositoryId`,
   `headSha`), snapshot completeness (`complete`), an independent
   `expectedModule` for the finding, the verified `rule` identity, and a list of
   attributed reports.
2. Each report carries a caller-supplied `attribution` with `{ module, artifactId }`.
   Properties embedded inside the JUnit XML are never used to establish module
   or artifact ownership.
3. Every report in the snapshot is validated **before** filtering by
   `expectedModule`:
   - `installationId`, `repositoryId`, and `headSha` must match `scope`.
   - `module` and `artifactId` must be non-empty trimmed identifiers (up to 256
     characters, no control characters).
   - `artifactId` must be unique across the snapshot. Duplicate artifact IDs
     (including contradictory module ownership) fail closed with
     `NormalizationError('invalid_provenance')`.
   - Each report must have valid ArchUnit JUnit provenance at Tier 1 or Tier 2.
   - Total test cases across all reports are capped at 20,000.
4. Only reports whose trusted `module` equals `expectedModule` are forwarded to
   `assessArchUnitEvidence` (with attribution stripped). Ambiguity within the
   same module—duplicate test cases in one report or across multiple distinct
   artifacts for that module—is preserved and yields `state: 'unmatched'`.

## Distinct result states and messages

| State       | Condition                                                                     | `evidenceLevel`   | Message                                               |
| ----------- | ----------------------------------------------------------------------------- | ----------------- | ----------------------------------------------------- |
| `matched`   | Complete snapshot; one unambiguous failing test in `expectedModule`           | `test_reproduced` | `A matching ArchUnit test failed.`                    |
| `unmatched` | Complete snapshot; module present but passing, skipped, errored, or ambiguous | `null`            | `No unambiguous matching ArchUnit failure was found.` |
| `absent`    | Complete snapshot; no reports at all                                          | `null`            | `No CI evidence is available.`                        |
| `absent`    | Complete snapshot; reports exist for other modules, none for `expectedModule` | `null`            | `No CI evidence is available for module "<module>".`  |
| `unknown`   | Incomplete snapshot (`complete: false`)                                       | `null`            | `CI evidence availability is unknown.`                |

## Boundaries

This helper performs offline evaluation only. It does not fetch Java artifacts,
execute builds, or change upload admission (SARIF-only upload admission and
customer CI job provenance remain separate owner responsibilities).
