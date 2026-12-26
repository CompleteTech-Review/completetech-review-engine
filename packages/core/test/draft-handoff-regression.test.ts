import { describe, expect, it } from 'vitest';
import {
  InvalidReviewRunTransitionError,
  mapReviewRunNoncompletionToCheck,
  transitionReviewRun,
  type ReviewRunLifecycle,
} from '../src/review-run-lifecycle.js';
import { ReviewFailureModeSchema } from '../src/state-mapping.js';

type Event =
  | { action: 'opened'; draft: true }
  | { action: 'ready_for_review'; draft: false }
  | { action: 'converted_to_draft'; draft: true };

// A deterministic model of a single serialized handoff, not a runtime scheduler.
class SyntheticHandoff {
  runs: ReviewRunLifecycle[] = [];

  deliver(event: Event): void {
    if (event.action === 'opened') return;
    if (event.action === 'ready_for_review') {
      if (this.runs.some((run) => run.status === 'running')) return;
      const admitted = { status: 'admitted', decision: null, reason: null } as const;
      this.runs.push(
        transitionReviewRun(admitted, { status: 'running', decision: null, reason: null }),
      );
      return;
    }
    this.runs = this.runs.map((run) =>
      run.status === 'running'
        ? transitionReviewRun(run, {
            status: 'cancelled',
            decision: 'incomplete',
            reason: 'execution_cancelled',
          })
        : run,
    );
  }
}

describe('synthetic draft handoff', () => {
  it('starts only when ready and records cancellation as nonpassing', () => {
    const handoff = new SyntheticHandoff();
    handoff.deliver({ action: 'opened', draft: true });
    expect(handoff.runs).toEqual([]);
    handoff.deliver({ action: 'ready_for_review', draft: false });
    handoff.deliver({ action: 'ready_for_review', draft: false });
    expect(handoff.runs).toEqual([{ status: 'running', decision: null, reason: null }]);
    handoff.deliver({ action: 'converted_to_draft', draft: true });
    const cancelled = handoff.runs[0]!;
    expect(cancelled).toEqual({
      status: 'cancelled',
      decision: 'incomplete',
      reason: 'execution_cancelled',
    });
    for (const mode of ReviewFailureModeSchema.options) {
      expect(mapReviewRunNoncompletionToCheck(cancelled, mode)).toMatchObject({
        checkConclusion: 'action_required',
        effectiveFailureMode: 'fail_closed',
      });
    }
    expect(() =>
      transitionReviewRun(cancelled, {
        status: 'completed',
        decision: 'non_blocking',
        reason: null,
      }),
    ).toThrow(InvalidReviewRunTransitionError);
    handoff.deliver({ action: 'converted_to_draft', draft: true });
    expect(handoff.runs).toEqual([cancelled]);
  });
});
