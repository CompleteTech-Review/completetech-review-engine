# ReleaseGuard platform shard coverage

`evaluateReleasePlatformShardCoverage` is an offline adapter that checks whether
each platform's expected compatibility test artifacts are present before calling
`evaluateReleasePlatformTestBinding`. The caller supplies a single head `scope`,
a trusted `expectedArtifacts` inventory of `{ platform, artifactId }` entries,
normalized platform-bound `reports`, and `findings`.

## Validation and coverage rules

1. **Unambiguous inventory:** Every expected entry must have bounded opaque
   `platform` and `artifactId` labels. Duplicate expected `artifactId` entries
   (same or different platform) are rejected with `invalid_provenance`.
2. **Scope and report provenance:** All reports—including reports that no
   finding selects—are validated via `evaluateReleasePlatformTestBinding` before
   matching. Mismatched installation IDs, repository IDs, stale head SHAs, and
   contradictory artifact ownership across reports are rejected with
   `invalid_provenance`.
3. **Expected ownership:** Every observed report's `artifactId` must appear in
   `expectedArtifacts` with the exact same `platform`. Unexpected artifact IDs
   or mismatched owners are rejected with `invalid_provenance`.
4. **Unique artifacts vs. report records:** Coverage tracks unique observed
   `artifactId` values per platform. Multiple report records from the same
   `artifactId` satisfy only that one artifact and never compensate for a
   different missing shard. An empty normalized report (`testCases: []`) from an
   expected `artifactId` counts as observed coverage without promoting any
   finding.
5. **Existing completeness policy:** Findings whose platform has all expected
   artifacts are evaluated with `complete: true` against the full `reports`
   array, preserving original `reportIndex` and `testIndex` values and existing
   evidence levels (`runtime_verified` is preserved; only a unique matching
   failure can raise `model_inferred` or `static_tool` to `test_reproduced`).
   Findings whose platform is missing any expected artifact—or has no expected
   inventory—are evaluated with `complete: false`. When any expected artifact is
   missing, `complete` is `false`, `missingArtifacts` lists the missing entries,
   and `card`/`summary` report unknown availability.

## Scope limits

This module is offline only. It does not infer platform names from JUnit XML,
add new evidence ranks, call external CI systems, authenticate labels, or add
public package exports. Live ReleaseGuard integration, trusted upload binding,
and Cargo semver evidence remain outside this module.
