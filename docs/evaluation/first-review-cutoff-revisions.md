# First-review cutoff revisions

This note records offline verification of how `firstReviewPresetEvidence`,
`reviewLatencyByPullRequest`, and `firstReviewPrDistribution` behave when
later verified evidence fills gaps across successive observation cutoffs
(`asOfMs`) with fixed admissions.

Test coverage lives in
[`packages/evaluation/test/first-review-cutoff-revisions.test.ts`](../../packages/evaluation/test/first-review-cutoff-revisions.test.ts).
No metric definitions, clocks, or production telemetry were changed.

## Snapshot sequence verified

All snapshots reuse the same recorded receipts, case-to-PR mappings, and
fixed admissions (`deadlineMs = 100`) across two pinned version groups
(`agentVersion: '1'` and `'2'`), both mapping cases to `org/repo#10`:

1. **`asOfMs: 180`, no publications.** Both groups have pending and failed
   cases, `measuredPullRequests: 0`, `durationsMs: []`, and
   `percentilesMs: null`.
2. **`asOfMs: 250`, late receipt, exact retry, and exact-deadline receipt.**
   - `v1-pr10-a` receives `v1-pr10-a-later` (`publishedAtMs: 230`, duration
     `130`, late) plus an exact idempotent retry counted once.
   - `v1-pr10-b` (previously failed at `failedAtMs: 160`) receives
     `v1-pr10-b-deadline` (`publishedAtMs: 210`, duration
     `210 - 110 === 100`, not late). On shared PR #10 it wins over the late
     `230` receipt.
   - `v1-pr11-a` stays pending and becomes late (`250 - 120 = 130`).
3. **`asOfMs: 280`, delayed observation of an earlier publication.**
   - `v1-pr10-a` receives `v1-pr10-a-earlier` (`publishedAtMs: 190`, duration
     `90`, not late), revising shared PR #10 downward from `100` ms to `90` ms
     and reducing `v1-pr10-a` and PR #10 late counts to `0`.
   - `v1-pr11-a` receives `v1-pr11-a-pub` (`publishedAtMs: 270`, duration
     `150`, late) and a beyond-cutoff receipt `v1-pr11-a-future`
     (`publishedAtMs: 300`), which is excluded at `asOfMs: 280`.
   - Nearest-rank percentiles over `[90, 150]` revise to `p50Ms: 90`,
     `p95Ms: 150`, `p99Ms: 150`, `minMs: 90`, `maxMs: 150`.
4. **`asOfMs: 320`, cutoff past the later receipt.**
   - `v1-pr11-a-future` (`300`) is now eligible but does not supersede
     `v1-pr11-a-pub` (`270`). Group `v1` stays at `[90, 150]`.
   - Group `v2` remains isolated with `measuredPullRequests: 0`,
     `durationsMs: []`, and `percentilesMs: null` throughout.

Earlier reports captured with `structuredClone` remain equal after subsequent
snapshot calls. For unobserved cases, deadline equality
(`asOfMs - admittedAtMs === deadlineMs`) is verified as not late while
`deadlineMs + 1` is late.

## Why receipt arrival order cannot stand in for publication time

A verified review receipt can arrive in an observation batch after a later
publication—due to delayed ingestion, retries, or out-of-order delivery—even
though its `publishedAtMs` is earlier. In the snapshot sequence above,
`v1-pr10-a-earlier` (`publishedAtMs: 190`) arrives after `v1-pr10-a-later`
(`230`) and `v1-pr10-b-deadline` (`210`).

If the harness used receipt arrival order instead of `publishedAtMs`:

- First-arriving `v1-pr10-a-later` (`230`, `130` ms) would misclassify
  `v1-pr10-a` as late when an earlier verified publication (`190`, `90` ms)
  was already within the deadline.
- Shared PR #10 would fail to revise downward from `100` ms (`v1-pr10-b`) to
  `90` ms (`v1-pr10-a`), skewing PR-level latency and nearest-rank
  percentiles depending on delivery timing rather than actual publication.
- Reordering the same verified publication batch would produce different
  metrics instead of a deterministic result.

Selecting the earliest eligible verified publication by `publishedAtMs` (with
the existing deterministic tie-break on `admittedAtMs`, `runId`, `caseId`,
`headDigest`, and `receiptId`) ensures revisions converge to the same
measurement regardless of arrival order.

## Evidence boundaries

- These tests use synthetic, offline, caller-supplied inputs and perform no
  GitHub calls, database reads, or network I/O.
- They do not establish live GitHub delivery ordering, durable receipt
  storage, or runtime SLO compliance. Verified §18A results from `#409`
  remain separate maintainer work.
