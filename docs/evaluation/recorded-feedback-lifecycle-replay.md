# Recorded feedback lifecycle replay

`packages/evaluation/test/recorded-feedback-lifecycle-replay.test.ts` exercises
`replayRecordedEvaluation` offline across three independent synthetic records produced
with `runMockReview` and `composeConsolidatedReview` for the same two findings across
a developer feedback sequence.

## Synthetic scenario

Each snapshot reviews the same synthetic files (`src/first.ts` and `src/second.ts`, each
containing `eval(input)`, paired with adjacent `.test.ts` files so only the two
`security/no-eval` blocker findings are emitted). The corpus case matches `src/first.ts`
as the single expected finding (`truePositives: 1`, `falsePositives: 1`,
`falseNegatives: 0`, `blockingTruePositives: 1`, `blockingFalsePositives: 1`).

| Snapshot          | First finding feedback   | First finding state / epoch | Second finding state / epoch | Planned `published` events |
| ----------------- | ------------------------ | --------------------------- | ---------------------------- | -------------------------- |
| `before-feedback` | none                     | `confirmed` / `1`           | `confirmed` / `1`            | 2 (`first`, `second`)      |
| `after-dismissal` | `dismiss`                | `rejected` / `1`            | `confirmed` / `1`            | 1 (`second`)               |
| `after-reopening` | `dismiss`, then `reopen` | `detected` / `2`            | `confirmed` / `1`            | 1 (`second`)               |

## Observable lifecycle transitions

The replay check (`checkLifecycles` in `packages/evaluation/src/recorded-replay.ts`)
observes and validates the following transitions against `FindingLifecycleSchema`,
`MockReviewResult.lifecycles`, and `DryRunPayload.lifecycleEvents`:

1. **Initial assessment**: `detected` (epoch `1`, `actorId: 'mock-reviewer'`),
   `verification` (epoch `1`, `reason: 'Evidence evaluated.'`), and for
   non-`model_inferred` findings, `confirmed` (epoch `1`, `actorId: 'policy'`,
   `reason: 'Evidence-backed finding.'`).
2. **Optional vote dispute**: `disputed` immediately following the initial assessment
   when `actorId === 'verifier'` and `reason === 'Model votes disagree.'`.
3. **Dismissal**: `confirmed -> disputed -> rejected` at epoch `1` from the same
   feedback actor and reason (sharing the signal timestamp when explicit).
4. **Reopening**: starts epoch `2` with a fresh `detected` event (`fromState: null`)
   while preserving prior epoch `1` events.
5. **Planned publication**: one `published` event per finding currently in `confirmed`,
   with matching `findingId`, matching `epoch`, and `PLANNED_PUBLICATION_DETAILS`
   metadata. Findings in `rejected` or reopened `detected` state cannot receive a
   planned `published` event.

## Inconsistency checks and direct scoring comparison

- Each valid snapshot and the combined three-snapshot batch match direct
  `scoreEvaluationCase` and `aggregateEvaluationScores` outputs exactly.
- Inconsistent batches throw `Recorded evaluation invalid input` before returning
  metrics, both as single-case runs and when the tampered case is last in the batch:
  - substituting a stale/mismatched `epoch` on a confirmed finding's planned
    `published` event while keeping counts and `headSha` unchanged;
  - substituting a stale `epoch: 1` on a reopened finding's `detected` event (expected
    epoch `2`);
  - duplicating one confirmed finding's planned `published` event in place of the
    other confirmed finding's event while keeping `lifecycleEvents.length`, finding
    counts, and `headSha` unchanged;
  - substituting a planned `published` event for the reopened (non-confirmed) finding
    in place of the unchanged confirmed finding.

## Scope and limits

- **Offline synthetic data only**: no database, storage layer, live feedback
  collection, GitHub webhooks, or policy changes are exercised.
- **No persistence or execution claims**: `runRecordedEvaluation`, PostgreSQL storage,
  and live review workflows are outside this test.
- **No re-confirmation after reopen**: `runMockReview` applies `consensusSignals`
  before `feedbackSignals`, so this suite exercises `reopen` ending at `detected`
  (epoch `2`) rather than a reopened finding reaching `confirmed` at epoch `2`.
