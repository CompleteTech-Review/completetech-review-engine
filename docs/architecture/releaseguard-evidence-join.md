# ReleaseGuard joined CI and Cargo semver evidence

`evaluateReleaseGuardEvidenceJoin` provides one offline assessment for
ReleaseGuard findings associated with both JUnit migration/compatibility tests
and Tier 1 `cargo-semver-checks` observations under a single installation,
repository and head SHA.

It delegates validation and evaluation to
[`evaluateReleaseGuardCi`](releaseguard-ci-evidence.md) and
[`evaluateCargoSemverEvidence`](cargo-semver-evidence.md), rather than
re-implementing report provenance checks, matching rules, or promotion policy.
Both evaluators are always invoked even when one source has no links, so stale
reports or scope mismatches are still rejected.

## Identity mapping and invariants

- Callers supply a common finding roster (`id` and prior `evidenceLevel`),
  explicit JUnit test links (`findingId` and `{ name, classname, path }`), and
  explicit Cargo public-item links (`findingId`, `crateName`, `crateVersion`,
  `publicItem`) alongside Cargo `authorizedLinks`.
- Duplicate finding IDs in the roster, duplicate `findingId` entries in either
  source's links, and links naming unknown finding IDs are rejected with
  `invalid_input`.
- Results from each delegated evaluator are indexed by `findingId` and joined
  back to the roster by ID, never by array position. Reversed or sparse link
  orders cannot move a result onto another finding.
- Each finding retains both sources' `complete` flag, `linked` flag,
  `evidenceLevel`, and match references (`reportIndex`/`testIndex` for CI,
  `reportIndex`/`observationIndex` and `status` for Cargo).
- The joined `evidenceLevel` keeps the strongest level among the prior roster
  level and both delegated results. A compatible Cargo check does not downgrade
  or block a promotion established by a unique failing compatibility test.
- Cargo observations alone remain static evidence and cannot promote a finding
  to `test_reproduced` without independent test reproduction.
- Diagnostic text is never interpreted to infer links or proof.

## Availability text

The returned `card` and `summary` report availability plainly for both sources,
distinguishing:

- both inventories incomplete (availability unknown),
- both inventories complete and empty (no evidence available), and
- mixed or populated snapshots (combining the delegated CI and Cargo messages).

Per-source `card`, `summary`, `complete`, and `reportCount` fields are preserved
under `sources.ci` and `sources.cargo`.

## Boundaries and open work

This module is offline only. It does not execute Cargo or test runners, add an
upload format, authenticate execution provenance, establish snapshot
completeness, or wire results into live product surfaces. Trusted adapters and
review/UI integration remain required before end-to-end ReleaseGuard CI evidence
can be marked complete.
