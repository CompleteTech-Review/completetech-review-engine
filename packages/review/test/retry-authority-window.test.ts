import { describe, expect, it } from 'vitest';
import {
  planReviewRetry,
  type ReviewRetryPlanInput,
  type ReviewWriteObservation,
} from '../src/review-retry-plan.js';

const reviewKey = 'run:authority-window';
const firstWriteKey = `ctr:1:${'a'.repeat(64)}`;
const updateWriteKey = `ctr:1:${'b'.repeat(64)}`;
const headSha = 'c'.repeat(40);
const reviewId = 741;
const bodyDigest = 'sha256:authority-window';

type Scenario = {
  readonly name: string;
  readonly writeKey: string;
  readonly update?: ReviewRetryPlanInput['update'];
  readonly dispatch: {
    readonly action: 'retry' | 'update';
    readonly dispatch: true;
    readonly reviewKey: string;
    readonly writeKey: string;
    readonly targetReviewId?: number;
  };
};

const scenarios: readonly Scenario[] = [
  {
    name: 'new review',
    writeKey: firstWriteKey,
    dispatch: {
      action: 'retry',
      dispatch: true,
      reviewKey,
      writeKey: firstWriteKey,
    },
  },
  {
    name: 'deliberate update',
    writeKey: updateWriteKey,
    update: { targetReviewId: reviewId, previousWriteKey: firstWriteKey },
    dispatch: {
      action: 'update',
      dispatch: true,
      reviewKey,
      writeKey: updateWriteKey,
      targetReviewId: reviewId,
    },
  },
];

function input(
  scenario: Scenario,
  overrides: Partial<ReviewRetryPlanInput> = {},
): ReviewRetryPlanInput {
  const observation = overrides.observation ?? {
    kind: 'absent' as const,
    reviewKey,
    writeKey: scenario.writeKey,
    retryAfter: 200,
  };
  return {
    reviewKey,
    writeKey: scenario.writeKey,
    headSha,
    currentHeadSha: headSha,
    authorized: true,
    now: 100,
    observation,
    ...(scenario.update ? { update: scenario.update } : {}),
    ...overrides,
  };
}

describe('review retry authority window', () => {
  it.each(scenarios)(
    '$name waits through withdrawal and a later supplied deadline before one eligible dispatch',
    (scenario) => {
      let eligibleDispatches = 0;
      const decide = (overrides: Partial<ReviewRetryPlanInput> = {}) => {
        const plan = planReviewRetry(input(scenario, overrides));
        if (plan.dispatch) eligibleDispatches += 1;
        return plan;
      };

      expect(decide()).toEqual({ action: 'defer', dispatch: false, reason: 'retry-after' });
      expect(() => decide({ now: 200, authorized: false })).toThrow(/denied/);
      expect(eligibleDispatches).toBe(0);

      expect(
        decide({
          now: 200,
          authorized: true,
          observation: {
            kind: 'absent',
            reviewKey,
            writeKey: scenario.writeKey,
            retryAfter: 350,
          },
        }),
      ).toEqual({ action: 'defer', dispatch: false, reason: 'retry-after' });
      expect(eligibleDispatches).toBe(0);

      expect(
        decide({
          now: 350,
          authorized: true,
          observation: {
            kind: 'absent',
            reviewKey,
            writeKey: scenario.writeKey,
            retryAfter: 350,
          },
        }),
      ).toEqual(scenario.dispatch);
      expect(eligibleDispatches).toBe(1);
      expect(scenario.dispatch.reviewKey).toBe(reviewKey);
      expect(scenario.dispatch.writeKey).toBe(scenario.writeKey);
      if (scenario.update) expect(scenario.dispatch.targetReviewId).toBe(reviewId);
    },
  );

  it.each(scenarios)(
    '$name keeps receipt recovery separate from dispatch authorization',
    (scenario) => {
      const pending: ReviewWriteObservation = {
        kind: 'pending',
        reviewKey,
        writeKey: scenario.writeKey,
      };
      const unknown: ReviewWriteObservation = {
        kind: 'unknown',
        reviewKey,
        writeKey: scenario.writeKey,
      };
      expect(planReviewRetry(input(scenario, { authorized: false, observation: pending }))).toEqual(
        {
          action: 'reconcile',
          dispatch: false,
        },
      );
      expect(planReviewRetry(input(scenario, { authorized: false, observation: unknown }))).toEqual(
        {
          action: 'defer',
          dispatch: false,
          reason: 'uncertain',
        },
      );

      const accepted: ReviewWriteObservation = {
        kind: 'accepted',
        reviewKey,
        writeKey: scenario.writeKey,
        reviewId,
        headSha,
        bodyDigest,
      };
      const acceptedPlan = planReviewRetry(
        input(scenario, { authorized: false, observation: accepted }),
      );
      expect(acceptedPlan).toEqual({
        action: 'return-receipt',
        dispatch: false,
        receipt: {
          reviewKey,
          writeKey: scenario.writeKey,
          state: 'completed',
          reviewId,
          headSha,
          bodyDigest,
        },
      });
      if (acceptedPlan.action !== 'return-receipt') throw new Error('expected receipt');

      const replay = planReviewRetry(
        input(scenario, {
          authorized: true,
          observation: {
            kind: 'completed',
            reviewKey,
            writeKey: scenario.writeKey,
            receipt: acceptedPlan.receipt,
          },
        }),
      );
      expect(replay).toEqual({
        action: 'return-receipt',
        receipt: acceptedPlan.receipt,
        dispatch: false,
      });
    },
  );
});
