# Suppression feedback timeline test

This document describes the offline timeline test in
[`packages/core/test/suppression-feedback-timeline.test.ts`](../../packages/core/test/suppression-feedback-timeline.test.ts),
which composes the captured feedback contract, polarity table, and lifecycle projection
with `createLearnedSuppression` and `matchLearnedSuppression` across a sequence of reviews.
It complements [`learned-suppressions.md`](learned-suppressions.md) and
[`feedback-signals.md`](feedback-signals.md) (related to #782 and #783).

## Local command

Run the single test file with one worker:

```bash
pnpm --filter @ctr/core exec vitest run --maxWorkers=1 test/suppression-feedback-timeline.test.ts
```

## What the test establishes

- **Kind enumeration and polarity gating:** All eight `CapturedFeedbackKindSchema` values
  are checked against `FEEDBACK_POLARITY`. Only rejected kinds (`thumbs_down`, `dismiss`,
  `false_positive`) can back an audited suppression rule; accepted (`resolve`,
  `suggestion_applied`, `thumbs_up`), cleared (`reopen`), and neutral (`override`) kinds
  are rejected by `createLearnedSuppression`.
- **Lifecycle projection:** `lifecycleFeedbackFor` and `applyFeedbackSignal` move a
  published finding to `resolved` for `resolve`/`suggestion_applied`, reopen to epoch 2
  for `reopen`, move through `disputed` to `rejected` for `dismiss`/`false_positive`, and
  return `undefined` for reactions (`thumbs_up`, `thumbs_down`) and `override`.
- **Timestamp offsets and exact boundaries:** Equivalent UTC instants written with `Z`,
  `+00:00`, `+02:00`, `-05:00`, `-04:00`, and `+09:00` behave identically across feedback
  time, activation (`startsAt`), revocation (`revokedAt`), expiry (`expiresAt`), and
  evaluation time. Matching is half-open: active at `startsAt`, inactive 1 ms before
  `startsAt`, inactive at `revokedAt` (before natural expiry), active 1 ms before
  `expiresAt`, and inactive at `expiresAt`.
- **Multi-review sequence:** A rule backed by an earlier `thumbs_down` matches during a
  later review, stops matching at revocation before its natural expiry, and stays inactive
  after a newer rule for the same fingerprint is created from a different finding, run,
  rejection kind (`false_positive`), idempotency key, and audit identity.
- **Scope isolation:** Matches require exact agreement on `tenantId`, `repositoryId`,
  `agentId`, and `fingerprint`.
- **No feedback substitution:** Reusing an older captured feedback event with a different
  `findingId`, a different `reviewRunId`, or both fails closed in
  `createLearnedSuppression`.

## Out of scope

- Persistence (append-only feedback storage and suppression/audit transactions).
- Automatic rule selection or learning heuristics.
- Policy thresholds, expiry durations, or owner approval decisions.
- Live GitHub webhook delivery, caller authentication, or provenance verification.
