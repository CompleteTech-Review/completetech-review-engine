# Sweep same-SHA distinct pull request verification

`apps/worker/test/sweep-same-sha-distinct-pulls.test.ts` drives
`createOpenPrSweep` through `createSweepRecoveryEnqueue` and a local in-memory
recovery store in both `paged` and `legacy` inventory modes.

## What it proves

- Two open pull requests in `repo-alpha` (`#12` and `#19`) share the same head
  SHA (`111...111`), and in `paged` mode they are split across two
  `openHeadPage` responses.
- A sibling repository (`repo-beta`) repeats pull number `#12` with the same
  head SHA and resolves to a distinct `pullRequestId`.
- `repo-alpha#12` starts with a previously admitted run, so tick 1 reuses it,
  admits `repo-alpha#19`, and injects one transient admission failure for
  `repo-beta#12` (`{ admitted: 1, reused: 1, failed: 1 }`).
- On tick 2, only `repo-alpha#19` advances to a new SHA (`222...222`); it is
  admitted under a new processing key while `repo-beta#12` recovers
  independently at its original key (`{ admitted: 2, reused: 1, failed: 0 }`).
- On tick 3, all three open heads reuse their durable runs
  (`{ admitted: 0, reused: 3, failed: 0 }`), leaving four distinct run bindings.
- Recorded pull-request lookup keys, snapshot lookup keys, and
  `reviewRunProcessingKey(...)` admission keys match the durable fixture store,
  and scheduled `createSweepReporter` summaries match the store deltas
  (incomplete on tick 1, complete `2` on tick 2, complete `0` on tick 3, zero
  alerts and zero report errors).

## Fixture assumptions

- Offline only: uses an in-memory map for durable run state, synthetic UUIDs and
  40-character hex SHAs, fake timers (`vi.useFakeTimers()`), no network calls,
  and no timer sleeps.
- Does not exercise PostgreSQL transactions, Temporal workflow enqueue handoff,
  live GitHub pagination, or production alert delivery.

## Local command

```bash
pnpm --filter @ctr/worker exec vitest run test/sweep-same-sha-distinct-pulls.test.ts --maxWorkers=1
```
