# Profiler sample comparison for PerfLens

`assessProfilerSampleComparison` adds an offline profiler-specific input path on
top of [`assessPerfLensComparison`](perflens-ci-evidence.md).

## Input contract

The caller supplies:

- review scope (`tenantId`, `installationId`, `repositoryId`, `headSha`),
- target finding (`id`, `headSha`, `evidenceLevel`) and `reviewId`,
- snapshot completeness flag (`complete`),
- `sampleSets`: up to 100 caller-normalized paired sample sets (`id`, optional
  `baseline`, optional `current`), where each sample specifies:
  - `workload`,
  - `targetKind` (`stack` or `symbol`) and non-empty trimmed `target`,
  - `captureMethod`,
  - `units`,
  - observation `window` (`durationMs`, optional `startMs`/`endMs` with
    `endMs > startMs`),
  - `revision` (40-char hex git SHA),
  - `sampleCount` and `value`,
- separately trusted `binding` containing the expected `baselineRevision`,
  `headSha`, `reviewId`, `findingId`, `workload`, `targetKind`, `target`,
  `captureMethod`, `units`, `window`, optional `sampleSetId`, caller-supplied
  `outcome`, `source`, `origin`, `tier`, `evidenceRef`, and
  `executionAttestation` (`verified`, `verifierId`, `attestedAt`).

All schemas use `z.strictObject`, so raw traces, frame arrays, and other
unrecognized payloads are rejected without mutation.

## Validation and delegation

1. A `finding.headSha !== scope.headSha` throws `PerfLens CI scope mismatch`,
   matching `assessPerfLensCi`.
2. Empty `sampleSets` or an unmatched `binding.sampleSetId` delegates to
   `assessPerfLensCi` with `evidence: []`, preserving the existing card and
   summary wording for unavailable evidence.
3. Duplicate sample set IDs or multiple candidate sample sets return an
   inconclusive result (`status: 'competing_sample_sets'`) without picking one.
4. A missing `baseline` or `current` sample delegates to
   `assessPerfLensComparison` with `complete: false`, returning
   `status: 'incomplete_pair'` and preserving the existing unknown/incomplete
   card and summary wording.
5. Before calling `assessPerfLensComparison`, the adapter checks exact matches
   for `reviewId`, `findingId`, `headSha`, `baselineRevision`, `workload`,
   `targetKind`, `target`, `captureMethod`, `units`, `window.durationMs`, and
   `executionAttestation.verified === true`.
6. A canonical metric key is derived deterministically from
   `(workload, targetKind, target, captureMethod, window.durationMs)` using
   SHA-256 (`profiler:<hex>`) so it fits within `assessPerfLensComparison`'s
   identifier length bound.
7. The verdict (`outcome`) and execution attestation remain caller-supplied.
   Sample counts and measurement values are never compared against thresholds;
   a higher `sampleCount` alone cannot prove reproduction.

## Exclusions and open limits

This module does not parse raw traces, execute profiling processes, perform
network calls, convert units, or introduce new performance thresholds. It is
not yet wired to live Action or CI ingestion or PR card publication. Live
ingestion, upload freshness, and sanitized real-world producer fixtures remain
with PerfLens and Action maintainers.
