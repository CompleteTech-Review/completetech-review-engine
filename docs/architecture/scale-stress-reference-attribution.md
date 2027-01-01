# ScaleArchitect k6 stress reference attribution

`assessScaleArchitectStressAssertions` binds each opaque `evidenceRef` to a
single canonical claim before adapting observations for
`assessScaleArchitectEvidence`. The canonical claim covers the execution scope
(`installationId`, `repositoryId`, `headSha`), `findingId`, the assertion tuple
(`scenarioId`, `metricId`, `thresholdId` with missing values encoded as `null`),
`executionVerified`, `outcomeVerified`, `runStatus`, and `thresholdOutcome`.

Previously, the adapter resolved outcome disagreement within matching threshold
tuples but dropped assertion identifiers before passing evidence downstream. If
the same `evidenceRef` appeared on both a matching verified failure and an
unrelated observation, another finding, another head or scope, a missing
threshold identity, or an aborted/unverified/non-failing record, that reference
could still promote the finding.

With per-reference claim tracking:

- Incompatible reuse of an `evidenceRef` across assertions, findings,
  execution scopes, or verification/status/outcome claims disqualifies that
  reference from promoting. The disqualified reference is still emitted once as
  unmatched inconclusive evidence so completeness messaging reflects that CI
  evidence was present without reproducing the finding.
- Exact repeated observations for the same `evidenceRef` share one canonical
  claim and deduplicate deterministically. Unique references are sorted before
  adaptation, making the output independent of observation order.
- Independent references keep existing behavior: distinct valid failure
  references all support `test_reproduced` (sorted deterministically), unrelated
  observations using separate references do not block promotion, and conflicting
  verified completed outcomes for the matching assertion tuple across distinct
  references remain inconclusive (`model_inferred`).

This note covers synthetic offline assessment only. It excludes load generation,
workload or endpoint fields, and live CI intake. Callers remain responsible for
authentication, scope authorization, current-head freshness, and independent
verification of findings and outcomes. Owner decisions on approved sanitized
fields and source authority remain open under issue #529.
