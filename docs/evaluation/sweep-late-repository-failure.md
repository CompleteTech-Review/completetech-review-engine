# Late repository pagination failure during open-PR sweep recovery

`apps/worker/test/sweep-late-repository-failure.test.ts` composes
`createOpenPrSweep`, `createSweepRecoveryEnqueue` (delegating to
`recoverOpenPullRequestHead`), and `createSweepReporter` against an in-memory
fake admission store.

## Scenario

The installation has two repository pages (`null` and `'repo-page-2'`) and
reuses pull number `12` across `repo-alpha`, `repo-beta`, and `repo-gamma`:

1. **Seed sweep (complete)**: reads `repo-alpha` and admits PR `#12`
   (`{ admitted: 1, reused: 0, failed: 0 }`). Reporter exports
   `{ evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: false }`
   with no alert.
2. **Late repository failure (incomplete)**: completes paginated open-head
   listings for `repo-alpha` (pages `null` and `'alpha-page-2'`) and
   `repo-beta`, admitting `repo-alpha` `#15` and `repo-beta` `#12` while reusing
   `repo-alpha` `#12`, then fails when reading repository page `'repo-page-2'`
   (`{ admitted: 2, reused: 1, failed: 1 }`). Reporter exports
   `{ evidence: 'incomplete', missedPullRequests: null, twoPositiveEligible: null }`,
   with no alert, and breaks the consecutive-miss streak.
3. **Webhook win before restart**: a webhook admits the previously unvisited
   `repo-gamma` `#12` directly through the shared admission store (`run-4`).
4. **Recovery sweep from page one (complete)**: restarts repository pagination
   at `null`, replays page 1 (reusing `repo-alpha` `#12`, `#15`, and `repo-beta`
   `#12`), reads `repo-gamma`, reuses the webhook winner `repo-gamma` `#12`, and
   admits `repo-gamma` `#19` once (`{ admitted: 1, reused: 4, failed: 0 }`).
   Because sweep 2 was incomplete, reporter exports
   `{ evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: false }`
   with no alert.
5. **Next positive sweep (complete)**: discovers `repo-gamma` `#20`
   (`{ admitted: 1, reused: 5, failed: 0 }`). Reporter exports
   `{ evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: true }`
   and delivers one alert: `[{ missedPullRequests: 1 }]`.
6. **Steady-state replay (complete)**: reuses all six runs
   (`{ admitted: 0, reused: 6, failed: 0 }`). Reporter exports
   `{ evidence: 'complete', missedPullRequests: 0, twoPositiveEligible: false }`
   with no additional alert.

## What the fake store tracks

The fake admission store indexes runs by both:

- the full identity key `tenantId|installationId|repositoryId|pullNumber|headSha`
- the `reviewRunProcessingKey(snapshot)` value used by `recoverOpenPullRequestHead`

It asserts that both maps stay aligned, that pull number `12` in `repo-alpha`,
`repo-beta`, and `repo-gamma` produces distinct keys, that prior admissions
survive the page-2 failure, that the webhook winner receives no second run, and
that newly discovered work is admitted once.

## Reproduction

```bash
pnpm --filter @ctr/worker exec vitest run --maxWorkers=1 test/sweep-late-repository-failure.test.ts
```

## Limits

This is a deterministic offline unit/composition test using synthetic pages and
an in-memory admission store. It does not exercise GitHub pagination or rate
limits, Postgres transactions or unique constraints, durable Temporal workflow
handoff, multi-process concurrency, production scheduling, or real metric
export and alert delivery backends. Live services and production code remain
out of scope.
