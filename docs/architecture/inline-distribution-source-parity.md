# Inline distribution source parity

`inlineVolumeDistributionReport` in
`packages/evaluation/src/inline-volume-distribution.ts` previously called
`mappedInlineCommentsReport(input)` and then iterated `input.evaluations` and
`input.mappings` a second time to build the per-PR frequency table and maximum
ties. Although `mappedInlineCommentsReport` protected its own private snapshot,
an input array with an inherited custom `[Symbol.iterator]` (for example via
`Object.setPrototypeOf`) could silently yield swapped PR assignments or receipt
counts during the distribution pass.

## Change

- Factored the existing capture and validation logic in
  `packages/evaluation/src/mapped-inline-comments.ts` into two internal helpers:
  - `captureMappedInlineCommentsInput(input)` reads `evaluations` and `mappings`
    once via own enumerable data descriptors, rejects proxies, sparse arrays,
    accessors and extra own properties, validates each entry with
    `evaluationDocumentDigest`, and returns plain cloned snapshot arrays.
  - `mappedInlineCommentsReportFromSnapshot(snapshot)` computes the validated
    mapped inline comment report directly from that captured snapshot without
    re-reading caller-owned collections.
- `mappedInlineCommentsReport(input)` now delegates to
  `mappedInlineCommentsReportFromSnapshot(captureMappedInlineCommentsInput(input))`,
  preserving its exact behaviour and validation errors.
- `inlineVolumeDistributionReport(input)` now captures `snapshot` once and uses
  it for both `mappedInlineCommentsReportFromSnapshot(snapshot)` and its own
  frequency table, maximum ties and mapped average reconciliation.
- Package exports (`packages/evaluation/src/index.ts`), metric definitions and
  storage are unchanged.

## Supported guarantees

- Inherited custom iteration on caller-supplied `evaluations` or `mappings`
  arrays is never invoked for either the base report or the distribution pass.
- Existing grouping by corpus digest and versioned `(agent, preset, model)`,
  replay deduplication, valid cross-run repeats of the same
  `(repository, pullRequestNumber)`, multiple cases mapped to one PR within a
  run, and deterministic tie ordering for `maximum.pullRequests` are unchanged.
- For every measured group, summing `reviews` and `inlineComments * reviews`
  across `frequencies` reconstructs `inlineVolumeDistribution.reviews`,
  `inlineCommentCoverage.distinctPullRequests` and `totalInlineComments`, and
  matches `inlineCommentsPerMappedPr`.
- Incomplete mapping coverage keeps `inlineVolumeDistribution` as `null` and
  `inlineVolumeDistributionStatus` as `'not_measured'`.

## Limits

- Offline only: performs no database, network, GitHub API or model provider I/O.
- Does not authenticate caller-supplied receipts or mappings against live GitHub
  pull request state or verify tenant isolation.
- Enforces the existing per-entry document limits from `evaluationDocumentDigest`
  and array length bounds (`10_000` evaluations, `320_000` mappings).
- Internal to `@ctr/evaluation`; neither module is exported from the package
  barrel.

## Evidence level

Offline unit tests in
`packages/evaluation/test/inline-distribution-source-parity.test.ts` cover
inherited custom iteration on both `mappings` and `evaluations`, a valid
cross-run repeat, multiple cases on one PR, tied maxima, independent frequency
reconstruction of total reviews and inline counts, and incomplete mapping
coverage. No live GitHub or database integration test is run for this change.
