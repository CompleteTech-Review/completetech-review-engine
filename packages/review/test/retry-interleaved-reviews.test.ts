import { deriveIdempotencyKey, IdempotencyKeySchema } from '@ctr/core';
import { describe, expect, it } from 'vitest';
import {
  planReviewRetry,
  type ReviewRetryPlan,
  type ReviewRetryPlanInput,
  type ReviewWriteObservation,
  type ReviewWriteReceipt,
} from '../src/review-retry-plan.js';

const tenantId = 'tenant-ctr';
const headSha = 'a'.repeat(40);

interface RunFixture {
  readonly name: 'run-a' | 'run-b';
  readonly runId: string;
  readonly reviewKey: string;
  readonly targetReviewId: number;
  readonly previousWriteKey: string;
  readonly writeKey: string;
  readonly bodyDigest: string;
  readonly retryAfter: number;
}

type TransitionKind =
  | 'pending'
  | 'uncertain'
  | 'absent-before-deadline'
  | 'absent-at-deadline'
  | 'accepted'
  | 'completed';

interface TraceStep {
  readonly run: 'run-a' | 'run-b';
  readonly transition: TransitionKind;
  readonly now: number;
}

function buildRun(
  name: 'run-a' | 'run-b',
  runId: string,
  targetReviewId: number,
  bodyDigest: string,
  retryAfter: number,
): RunFixture {
  const previousWriteKey = deriveIdempotencyKey({
    tenantId,
    runId,
    deliveryId: 'review-create',
    sourceSha: headSha,
  });
  const writeKey = deriveIdempotencyKey({
    tenantId,
    runId,
    deliveryId: 'review-edit-1',
    sourceSha: headSha,
  });

  return {
    name,
    runId,
    reviewKey: `run:${runId}`,
    targetReviewId,
    previousWriteKey,
    writeKey,
    bodyDigest,
    retryAfter,
  };
}

const runA = buildRun('run-a', 'interleaved-a', 101, 'sha256:run-a-edit-1', 1000);
const runB = buildRun('run-b', 'interleaved-b', 202, 'sha256:run-b-edit-1', 1200);
const runs: Record<'run-a' | 'run-b', RunFixture> = { 'run-a': runA, 'run-b': runB };
const siblings: Record<'run-a' | 'run-b', RunFixture> = { 'run-a': runB, 'run-b': runA };

function makeReceipt(run: RunFixture): ReviewWriteReceipt {
  return {
    reviewKey: run.reviewKey,
    writeKey: run.writeKey,
    state: 'completed',
    reviewId: run.targetReviewId,
    headSha,
    bodyDigest: run.bodyDigest,
  };
}

function makeObservation(run: RunFixture, transition: TransitionKind): ReviewWriteObservation {
  switch (transition) {
    case 'pending':
      return { kind: 'pending', reviewKey: run.reviewKey, writeKey: run.writeKey };
    case 'uncertain':
      return { kind: 'unknown', reviewKey: run.reviewKey, writeKey: run.writeKey };
    case 'absent-before-deadline':
    case 'absent-at-deadline':
      return {
        kind: 'absent',
        reviewKey: run.reviewKey,
        writeKey: run.writeKey,
        retryAfter: run.retryAfter,
      };
    case 'accepted':
      return {
        kind: 'accepted',
        reviewKey: run.reviewKey,
        writeKey: run.writeKey,
        reviewId: run.targetReviewId,
        headSha,
        bodyDigest: run.bodyDigest,
      };
    case 'completed':
      return {
        kind: 'completed',
        reviewKey: run.reviewKey,
        writeKey: run.writeKey,
        receipt: makeReceipt(run),
      };
  }
}

function makeInput(
  run: RunFixture,
  transition: TransitionKind,
  now: number,
  authorized = true,
  observation: ReviewWriteObservation = makeObservation(run, transition),
): ReviewRetryPlanInput {
  return {
    reviewKey: run.reviewKey,
    writeKey: run.writeKey,
    headSha,
    currentHeadSha: headSha,
    authorized,
    now,
    observation,
    update: {
      targetReviewId: run.targetReviewId,
      previousWriteKey: run.previousWriteKey,
    },
  };
}

const interleavedSteps: readonly TraceStep[] = [
  { run: 'run-a', transition: 'pending', now: 900 },
  { run: 'run-b', transition: 'pending', now: 900 },
  { run: 'run-a', transition: 'uncertain', now: 950 },
  { run: 'run-b', transition: 'uncertain', now: 950 },
  { run: 'run-a', transition: 'absent-before-deadline', now: 999 },
  { run: 'run-b', transition: 'absent-before-deadline', now: 1000 },
  { run: 'run-a', transition: 'absent-at-deadline', now: 1000 },
  { run: 'run-b', transition: 'absent-at-deadline', now: 1200 },
  { run: 'run-a', transition: 'accepted', now: 1201 },
  { run: 'run-b', transition: 'accepted', now: 1202 },
  { run: 'run-a', transition: 'completed', now: 1203 },
  { run: 'run-b', transition: 'completed', now: 1204 },
];

const expectedLiteralTrace: readonly {
  readonly run: 'run-a' | 'run-b';
  readonly transition: TransitionKind;
  readonly plan: ReviewRetryPlan;
}[] = [
  {
    run: 'run-a',
    transition: 'pending',
    plan: { action: 'reconcile', dispatch: false },
  },
  {
    run: 'run-b',
    transition: 'pending',
    plan: { action: 'reconcile', dispatch: false },
  },
  {
    run: 'run-a',
    transition: 'uncertain',
    plan: { action: 'defer', dispatch: false, reason: 'uncertain' },
  },
  {
    run: 'run-b',
    transition: 'uncertain',
    plan: { action: 'defer', dispatch: false, reason: 'uncertain' },
  },
  {
    run: 'run-a',
    transition: 'absent-before-deadline',
    plan: { action: 'defer', dispatch: false, reason: 'retry-after' },
  },
  {
    run: 'run-b',
    transition: 'absent-before-deadline',
    plan: { action: 'defer', dispatch: false, reason: 'retry-after' },
  },
  {
    run: 'run-a',
    transition: 'absent-at-deadline',
    plan: {
      action: 'update',
      dispatch: true,
      reviewKey: 'run:interleaved-a',
      writeKey: runA.writeKey,
      targetReviewId: 101,
    },
  },
  {
    run: 'run-b',
    transition: 'absent-at-deadline',
    plan: {
      action: 'update',
      dispatch: true,
      reviewKey: 'run:interleaved-b',
      writeKey: runB.writeKey,
      targetReviewId: 202,
    },
  },
  {
    run: 'run-a',
    transition: 'accepted',
    plan: {
      action: 'return-receipt',
      dispatch: false,
      receipt: {
        reviewKey: 'run:interleaved-a',
        writeKey: runA.writeKey,
        state: 'completed',
        reviewId: 101,
        headSha,
        bodyDigest: 'sha256:run-a-edit-1',
      },
    },
  },
  {
    run: 'run-b',
    transition: 'accepted',
    plan: {
      action: 'return-receipt',
      dispatch: false,
      receipt: {
        reviewKey: 'run:interleaved-b',
        writeKey: runB.writeKey,
        state: 'completed',
        reviewId: 202,
        headSha,
        bodyDigest: 'sha256:run-b-edit-1',
      },
    },
  },
  {
    run: 'run-a',
    transition: 'completed',
    plan: {
      action: 'return-receipt',
      dispatch: false,
      receipt: {
        reviewKey: 'run:interleaved-a',
        writeKey: runA.writeKey,
        state: 'completed',
        reviewId: 101,
        headSha,
        bodyDigest: 'sha256:run-a-edit-1',
      },
    },
  },
  {
    run: 'run-b',
    transition: 'completed',
    plan: {
      action: 'return-receipt',
      dispatch: false,
      receipt: {
        reviewKey: 'run:interleaved-b',
        writeKey: runB.writeKey,
        state: 'completed',
        reviewId: 202,
        headSha,
        bodyDigest: 'sha256:run-b-edit-1',
      },
    },
  },
];

describe('interleaved review retries on the same head', () => {
  it('derives distinct per-write keys from the core idempotency contract', () => {
    const keys = [runA.previousWriteKey, runA.writeKey, runB.previousWriteKey, runB.writeKey];
    for (const key of keys) {
      expect(IdempotencyKeySchema.safeParse(key).success).toBe(true);
    }
    expect(new Set(keys).size).toBe(4);
  });

  it('replays interleaved outcomes for both runs against the literal trace', () => {
    const acceptedReceipts = new Map<'run-a' | 'run-b', ReviewWriteReceipt>();
    const actualTrace = interleavedSteps.map((step) => {
      const run = runs[step.run];
      const observation =
        step.transition === 'completed'
          ? ({
              kind: 'completed',
              reviewKey: run.reviewKey,
              writeKey: run.writeKey,
              receipt: acceptedReceipts.get(step.run)!,
            } satisfies ReviewWriteObservation)
          : makeObservation(run, step.transition);

      const plan = planReviewRetry(makeInput(run, step.transition, step.now, true, observation));
      if (step.transition === 'accepted') {
        expect(plan.action).toBe('return-receipt');
        if (plan.action !== 'return-receipt') throw new Error('expected accepted receipt');
        acceptedReceipts.set(step.run, plan.receipt);
      }

      return { run: step.run, transition: step.transition, plan };
    });

    expect(actualTrace).toEqual(expectedLiteralTrace);
  });

  it('rejects sibling observation substitution and swapped nested receipts at every transition while keeping the original trace usable', () => {
    interleavedSteps.forEach((step, index) => {
      const run = runs[step.run];
      const sibling = siblings[step.run];
      const expected = expectedLiteralTrace[index]!;

      // Substitute the sibling observation directly at the matching transition.
      const siblingObservation = makeObservation(sibling, step.transition);
      expect(() =>
        planReviewRetry(makeInput(run, step.transition, step.now, true, siblingObservation)),
      ).toThrow(/Invalid or mismatched review write binding/);

      // Keep the current run's outer keys and swap only the nested receipt.
      const swappedReceiptObservation: ReviewWriteObservation = {
        kind: 'completed',
        reviewKey: run.reviewKey,
        writeKey: run.writeKey,
        receipt: makeReceipt(sibling),
      };
      expect(() =>
        planReviewRetry(makeInput(run, step.transition, step.now, true, swappedReceiptObservation)),
      ).toThrow(/Mismatched review write receipt/);

      // Original valid step remains usable and matches the literal trace.
      expect(planReviewRetry(makeInput(run, step.transition, step.now))).toEqual(expected.plan);
    });
  });

  it('rejects single-field nested receipt tampering while preserving valid completed readback', () => {
    const validReceipt = makeReceipt(runA);
    const siblingReceipt = makeReceipt(runB);

    const tamperedReceipts: ReviewWriteReceipt[] = [
      { ...validReceipt, reviewKey: siblingReceipt.reviewKey },
      { ...validReceipt, writeKey: siblingReceipt.writeKey },
      { ...validReceipt, reviewId: siblingReceipt.reviewId },
    ];

    for (const tampered of tamperedReceipts) {
      expect(() =>
        planReviewRetry(
          makeInput(runA, 'completed', 1203, true, {
            kind: 'completed',
            reviewKey: runA.reviewKey,
            writeKey: runA.writeKey,
            receipt: tampered,
          }),
        ),
      ).toThrow(/Mismatched review write receipt/);
    }

    expect(planReviewRetry(makeInput(runA, 'completed', 1203))).toEqual(
      expectedLiteralTrace[10]!.plan,
    );
  });

  it('fails closed when only one run loses authorization while the sibling continues normally', () => {
    // Non-dispatch states remain non-dispatching for the unauthorized run.
    expect(planReviewRetry(makeInput(runA, 'pending', 900, false))).toEqual({
      action: 'reconcile',
      dispatch: false,
    });
    expect(planReviewRetry(makeInput(runA, 'uncertain', 950, false))).toEqual({
      action: 'defer',
      dispatch: false,
      reason: 'uncertain',
    });

    // Confirmed absence fails closed for the unauthorized run both before and at its deadline.
    expect(() => planReviewRetry(makeInput(runA, 'absent-before-deadline', 999, false))).toThrow(
      /Stale head or denied review publication authority/,
    );
    expect(() => planReviewRetry(makeInput(runA, 'absent-at-deadline', 1000, false))).toThrow(
      /Stale head or denied review publication authority/,
    );

    // Sibling run retains authorization and completes its normal update lifecycle.
    expect(planReviewRetry(makeInput(runB, 'absent-before-deadline', 1000, true))).toEqual({
      action: 'defer',
      dispatch: false,
      reason: 'retry-after',
    });
    expect(planReviewRetry(makeInput(runB, 'absent-at-deadline', 1200, true))).toEqual({
      action: 'update',
      dispatch: true,
      reviewKey: runB.reviewKey,
      writeKey: runB.writeKey,
      targetReviewId: runB.targetReviewId,
    });
    expect(planReviewRetry(makeInput(runB, 'accepted', 1202, true))).toEqual(
      expectedLiteralTrace[9]!.plan,
    );
    expect(planReviewRetry(makeInput(runB, 'completed', 1204, true))).toEqual(
      expectedLiteralTrace[11]!.plan,
    );

    // Completed readback for the unauthorized run returns its recorded receipt without dispatching.
    expect(planReviewRetry(makeInput(runA, 'completed', 1203, false))).toEqual(
      expectedLiteralTrace[10]!.plan,
    );
  });
});
