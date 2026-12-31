# TestPilot sharded report composition

`composeTestpilotReportShards` is an internal, pure, offline composition step in `@ctr/evidence` for mapping changed lines when a single test's coverage is collected across multiple independently identified shards. The existing `buildTestpilotLineMap` expects unique `testId` values; this module validates a caller-supplied expected shard inventory, normalizes each shard through `normalizeCoverage` (LCOV or Cobertura XML), and unions covered lines per test without changing package exports or sandbox execution.

## Supported inputs

- `binding`: repository (`owner/repo`) and immutable lowercase 40- or 64-character hex `head`.
- `changedFiles`: changed line ranges indexed through `indexChangedLines`.
- `expected`: caller-supplied expected shard inventory entries containing `binding`, `testId`, `executionId`, and `shardId`. Each `(testId, shardId)` pair must be unique, and all expected shards for a given `testId` must share the same `executionId`.
- `shards`: independently attributed coverage shards containing `binding`, `testId`, `executionId`, `shardId`, explicit `attribution: 'per-test'`, `format` (`'lcov'` or `'cobertura-xml'`), trusted tool `provenance`, `bytes`, and optional `repositoryRoot`.

Identifiers (`testId`, `executionId`, `shardId`) must match `/^[A-Za-z0-9][A-Za-z0-9._:/#@+-]{0,255}$/`. Report contents, LCOV `TN` labels, and file names are never used to infer which tests ran. Aggregate reports without per-test attribution are rejected.

## Composition rules

- Repository and head bindings must match across the request, expected inventory, and shards (`TestpilotBindingMismatchError` on valid mismatch; `invalid_input` on malformed binding).
- Unexpected shards not present in `expected` are rejected. Shards whose `executionId` disagrees with `expected` throw `TestpilotShardProvenanceMismatchError`.
- Duplicate received `(testId, shardId)` entries are deduplicated only when binding, execution provenance, format, repository root, tool provenance, and raw bytes match exactly; any disagreement throws `TestpilotShardConflictError`.
- Missing expected shards do not fail the call; they are surfaced as `complete: false` overall and per test, listed in `missing` and `missingShardIds`, while received shard coverage remains mapped.
- For each test and changed file reported by at least one received shard, `covered` is the union of covered ranges across those shards. `uncovered` retains lines explicitly reported with zero hits in at least one shard and never covered in any shard. `notInstrumented` retains changed lines that were neither covered nor uncovered in any reporting shard. Files absent from all received shards for a test have `reported: false`.
- Output ordering is deterministic across reordered `changedFiles`, `expected`, and `shards`. Overlapping covered lines across multiple tests are counted once in `summary.coveredLines`.

## Exclusive shard ranges

`analyzeTestpilotShardExclusiveRanges` is a separate internal entry point that preserves the full `composeTestpilotReportShards` output under `lineMap` while computing which changed line ranges are covered exclusively by a single received shard within each test execution.

- It retains the normalized per-shard interval view from `normalizeCoverage` without re-parsing reports and sweeps sorted interval boundaries (`start` and `end + 1`) per test and changed file.
- Exclusivity is scoped to a single `(testId, executionId)` inventory, so identical shard names under different tests never collide.
- Identical duplicate deliveries are deduplicated before exclusivity calculation; conflicting duplicates, binding mismatches, and execution provenance mismatches are rejected.
- When a test is missing any expected shard, its `exclusivityStatus` is `'uncertain_missing_shards'` and definitive `exclusiveCovered` ranges are suppressed (`files: []`) for that test while complete sibling tests still report their exclusive ranges.
- It never infers a passing test or recommends dropping shards.

## Bounds and limits

Inputs are bounded to 64 expected shards, 64 received shard entries, 16 MiB total received bytes (before deduplication), 1,000,000 changed-line/shard combinations, 100,000 changed-file/shard combinations, and 100,000 output range associations (plus 100,000 retained per-shard covered intervals and 100,000 exclusive range associations in `analyzeTestpilotShardExclusiveRanges`), in addition to `normalizeCoverage` limits. Sparse arrays are rejected, and getter-backed inputs are snapshotted once.

This module is internal and not exported from `@ctr/evidence` or wired into the TestPilot pack or runtime. It does not authenticate caller-supplied provenance, verify Git objects, run tests in a sandbox, or read live GitHub check runs.
