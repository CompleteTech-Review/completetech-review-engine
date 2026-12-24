import { describe, expect, it } from 'vitest';
import { computeAgentDecision } from '../src/decision.js';
import {
  InvalidReviewRunTransitionError,
  mapReviewRunNoncompletionToCheck,
  transitionReviewRun,
} from '../src/review-run-lifecycle.js';
import { ReviewFailureModeSchema } from '../src/state-mapping.js';

const running = { status: 'running', decision: null, reason: null } as const;
const timeout = {
  status: 'failed',
  decision: 'incomplete',
  reason: 'execution_timed_out',
} as const;

describe('review execution and decision composition', () => {
  it.each([
    ['passed', 'non_blocking'],
    ['failed', 'blocking'],
    ['missing', 'incomplete'],
  ] as const)('preserves a completed evaluation with required work %s', (status, outcome) => {
    const decision = computeAgentDecision({
      findings: [],
      mandatoryTools: [{ tool: 'tests', status }],
    });
    expect(decision.outcome).toBe(outcome);
    const completed = transitionReviewRun(running, {
      status: 'completed',
      decision: decision.outcome,
      reason: null,
    });
    expect(completed).toEqual({ status: 'completed', decision: outcome, reason: null });
    expect(() => transitionReviewRun(completed, timeout)).toThrow(InvalidReviewRunTransitionError);
    expect(transitionReviewRun(completed, completed)).toEqual(completed);
  });

  it('does not let a late successful evaluation replace a committed timeout', () => {
    const failed = transitionReviewRun(running, timeout);
    const decision = computeAgentDecision({
      findings: [],
      mandatoryTools: [{ tool: 'tests', status: 'passed' }],
    });
    expect(decision.outcome).toBe('non_blocking');
    expect(() =>
      transitionReviewRun(failed, {
        status: 'completed',
        decision: decision.outcome,
        reason: null,
      }),
    ).toThrow(InvalidReviewRunTransitionError);
    for (const mode of ReviewFailureModeSchema.options) {
      expect(mapReviewRunNoncompletionToCheck(failed, mode)).toMatchObject({
        checkConclusion: 'failure',
        reviewEvent: 'COMMENT',
        effectiveFailureMode: 'fail_closed',
      });
    }
  });
});
