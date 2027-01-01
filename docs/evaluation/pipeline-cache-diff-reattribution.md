# PipelineGuard cache diff reattribution

`packages/evidence/test/pipeline-cache-diff-reattribution.test.ts` verifies that
replaying cached PipelineGuard SARIF report bytes for the same snapshot and
trusted digests reclassifies findings against each run's current `changedFiles`
diff rather than reusing earlier line classifications.

The existing `pipeline-config-cache-replay.test.ts` replays with empty
`changedFiles`. This test composes `runPipelinePackReports` with
`createCachedToolPackExecutor`, `MemoryToolResultStore`, and local ingestion
fixtures (`normalizeSarif`) for all three pinned PipelineGuard tools:
`actionlint` `1.7.7`, `zizmor` `1.12.1`, and `hadolint` `2.12.0`.

## Cases covered

Each run reuses the exact same `snapshot`, `pack`, `configurationRef`, literal
SARIF report bytes, and trusted SHA-256 digests, while supplying fresh distinct
`artifactId` bindings per tool:

1. `initial-window`: `.github/workflows/ci.yml` lines 9–12 and `Dockerfile` line
   5 (`3` `changed_line`, `3` `changed_file`, `0` `unchanged_file`).
2. `moved-window-same-counts`: `.github/workflows/ci.yml` lines 24–26 and
   `Dockerfile` lines 19–21. The aggregate counts stay identical (`3`
   `changed_line`, `3` `changed_file`, `0` `unchanged_file`), but every finding
   switches classification and location.
3. `dockerfile-removed-from-diff`: `Dockerfile` is omitted from `changedFiles`;
   both `hadolint` findings become `unchanged_file` while workflow findings stay
   attributed to `.github/workflows/ci.yml` (`2` `changed_line`, `2`
   `changed_file`, `2` `unchanged_file`).
4. `empty-diff`: all six findings become `unchanged_file`.

The test also checks:

- An uncached control running the exact same four requests produces identical
  outcomes, receipts, and exact per-finding classifications, executing `12` tool
  runs versus `3` cached runs.
- Per-tool cache metrics, `receipt`, `toolPack`, `binding`, and `provenance`
  match for every tool and every run.
- Earlier run outcomes, receipts, bindings, and classifications remain unchanged
  after subsequent cache-hit replays.
- Changing one tool's trusted `configDigest` invalidates and re-executes only
  that tool.
- Mutating caller-owned `changedFiles` after a run does not affect earlier
  classifications or later replays.

## Reproduction

```bash
pnpm --filter @ctr/evidence exec vitest run test/pipeline-cache-diff-reattribution.test.ts --maxWorkers=1
```

## Limits

- All execution, digest resolution, and ingestion are offline synthetic fixtures;
  no tool binaries, sandboxes, databases, object stores, or live services run.
- `runToolPackReport` does not forward `changedFiles` into `ports.ingest` for
  SARIF reports (unlike JUnit, coverage, and tool JSON). The test therefore
  classifies normalized SARIF findings with `indexChangedLines` and
  `matchChange`, matching `pipeline-guard-baseline-corpus.test.ts`.
- This is a deterministic unit/integration test for the cache-replay boundary,
  not an evaluation of real-world tool output, production cache wiring, or
  trusted digest derivation.
- Production code, CI policy, and quality floors are unchanged.
