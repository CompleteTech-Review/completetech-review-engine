# TestPilot retry coverage replay

`packages/evidence/test/testpilot-retry-coverage-replay.test.ts` is an offline
replay driving `composeTestpilotReportShards` directly to prove that rerunning
one test cannot inherit changed-line coverage from its earlier execution.

## Replay setup

Two tests (`test-alpha` and `test-beta`) share the same shard names (`shard-1`
and `shard-2`) at a stable repository/head binding. The changed-line set spans
overlapping and non-overlapping ranges across `src/billing.ts` (lines 1-8),
`src/tax.ts` (lines 1-3), and an omitted file `src/unreported.ts` (lines 1-2).

After establishing the initial baseline (`exec-alpha-1` and `exec-beta-1`),
only `test-alpha` is replaced in the independent expected inventory with
`exec-alpha-2`, while `test-beta` stays at `exec-beta-1`. The rerun drops
coverage on `src/billing.ts` lines 1, 2, and 6, gains coverage on line 4, and
omits `src/tax.ts`. `test-beta`'s first shard also contains a misleading
`TN:test-alpha` label to confirm identity is never inferred from report
contents or paths.

## Scenarios checked

Each scenario is run in both forward and reversed order of `changedFiles`,
`expected`, and `shards`:

- **Baseline run**: complete initial mapping with overlapping attribution on
  `src/billing.ts` lines 2-3 and distinct `uncovered` and `notInstrumented`
  ranges per test.
- **Superseded shards**: supplying `exec-alpha-1` shards against the
  `exec-alpha-2` inventory throws `TestpilotShardProvenanceMismatchError`.
- **Mixed attempts**: mixing `exec-alpha-1` and `exec-alpha-2` across shards
  (or inside the expected inventory itself) throws
  `TestpilotShardProvenanceMismatchError`.
- **Conflicting duplicates**: two shards for the same `(testId, shardId)` and
  current `executionId` with different bytes or tool provenance throw
  `TestpilotShardConflictError`.
- **Missing replacement**: omitting `exec-alpha-2/shard-2` returns
  `complete: false` overall and for `test-alpha`, keeps `test-beta` complete,
  lists the missing shard in `missing` and `missingShardIds`, and does not fall
  back to `exec-alpha-1`.
- **Exact retries and complete corrected run**: identical duplicate deliveries
  are deduplicated to `receivedShards: 4` and match the complete corrected run.
  `test-alpha` reports no coverage from `exec-alpha-1` on lines 1, 2, or 6 or
  `src/tax.ts`, while `test-beta` retains its own coverage.
- **Changed head control**: reusing expected entries or shards bound to another
  head throws `TestpilotBindingMismatchError`; rebinding the request, expected
  inventory, and shards together to the new head succeeds independently.

## Superseded reports vs. uncovered code

A superseded report, a missing shard, an uninstrumented line, and an explicit
zero-hit observation represent different states and must not be conflated:

- **Superseded report** (`executionId` mismatch or stale `head`): rejected with
  `TestpilotShardProvenanceMismatchError` or `TestpilotBindingMismatchError`.
  It is invalid provenance for the current inventory, not evidence that a line
  is uncovered.
- **Missing shard**: surfaced as `complete: false` and listed in `missing` and
  `missingShardIds`. Lines only covered in the absent shard appear as
  `notInstrumented` (or `reported: false` for an omitted file), not `uncovered`.
- **Uninstrumented or omitted line**: `notInstrumented` means a reporting shard
  never emitted a hit record for that changed line; `reported: false` means no
  received shard for that test reported the file at all.
- **Evidence of uncovered code**: `uncovered` contains only changed lines that
  a current, valid shard explicitly reported with zero hits and that no other
  shard for the same test covered (for example, `src/billing.ts` lines 1 and 5
  in `exec-alpha-2`).

## Scope and limits

This replay uses synthetic LCOV bytes and caller-supplied expected inventories.
It does not implement check selection, fetch artifacts, infer test identity from
paths or `TN` labels, execute tests, authenticate caller provenance, or contact
GitHub. Focused execution is:

```bash
pnpm --filter @ctr/evidence exec vitest run test/testpilot-retry-coverage-replay.test.ts --maxWorkers=1
```
