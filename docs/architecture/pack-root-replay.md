# Pack root replay isolation

`packages/evidence/test/pack-root-replay.test.ts` verifies that checkout-specific
test and coverage reports never acquire another checkout's path interpretation
through `createCachedToolPackExecutor`.

The test composes `createCachedToolPackExecutor` and `runToolPackReport` with the
real `normalizeJunit` and `normalizeCoverage` normalizers (for both `lcov` and
`cobertura-xml`) at the ingestion port, backed by `MemoryToolResultStore`. Two
synthetic checkouts (`/work/checkout-a` and `/work/checkout-b`) share identical
effective digests (`configDigest` and `blobDigest`), tenant ID, tool ID and
version:

- **Checkout-rooted reports re-execute:** When an executor result includes
  `repositoryRoot`, `createCachedToolPackExecutor` skips insertion into the
  store. Both invocations call the executor (`hits: 0`, `misses: 2`,
  `bytesUsed: 0`), pass only that invocation's `repositoryRoot` to ingestion,
  strip only that trusted prefix to `src/service.ts`, and emit receipts bound to
  their own snapshot and changed-line ranges.
- **Foreign absolute paths are rejected:** When checkout B's report references a
  path under `/work/checkout-a` while the trusted `repositoryRoot` is
  `/work/checkout-b`, `normalizeJunit` throws `NormalizationError('invalid_junit')`
  and `normalizeCoverage` throws `NormalizationError('invalid_coverage')`. The
  store remains empty.
- **Relative reports remain cacheable:** As a positive control, reports without
  `repositoryRoot` that use repository-relative paths execute once and hit the
  cache on the second run (`hits: 1`, `misses: 1`), while `runToolPackReport`
  still emits a distinct receipt and normalizes against each invocation's head
  changed-line ranges.

Sandbox execution, cache key derivation and cache policy are unchanged. This
fixture exercises offline ports with synthetic reports and does not establish
live sandbox isolation or production cache behavior.
