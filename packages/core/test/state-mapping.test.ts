import { describe, expect, it } from 'vitest';
import { mapWorkflowStateToCheck } from '../src/index.js';

const FAILURE_MODES = ['fail_closed', 'fail_open', 'fail_closed_for_mandatory'] as const;

describe('workflow state mapping', () => {
  it('maps every state under fail_closed', () => {
    const cases = [
      ['approved', 'success', 'APPROVE', false, false],
      ['approved_with_notes', 'success', 'COMMENT', false, false],
      ['changes_requested', 'failure', 'REQUEST_CHANGES', true, false],
      ['disputed', 'action_required', 'COMMENT', true, true],
      ['human_review', 'action_required', 'COMMENT', true, true],
      ['incomplete', 'action_required', 'COMMENT', true, true],
      ['failed', 'failure', 'COMMENT', true, false],
    ] as const;

    for (const [state, conclusion, event, blocking, requiresHuman] of cases) {
      const result = mapWorkflowStateToCheck({ state, failureMode: 'fail_closed' });
      expect(result.effectiveFailureMode).toBe('fail_closed');
      expect(result.checkConclusion).toBe(conclusion);
      expect(result.reviewEvent).toBe(event);
      expect(result.blocking).toBe(blocking);
      expect(result.requiresHuman).toBe(requiresHuman);
    }
  });

  it('defaults to fail_closed', () => {
    const result = mapWorkflowStateToCheck({ state: 'incomplete' });
    expect(result.requestedFailureMode).toBe('fail_closed');
    expect(result.effectiveFailureMode).toBe('fail_closed');
    expect(result.checkConclusion).toBe('action_required');
    expect(result.blocking).toBe(true);
  });

  it('allows optional incomplete and failed work under fail_open but not a real finding', () => {
    expect(
      mapWorkflowStateToCheck({
        state: 'incomplete',
        failureMode: 'fail_open',
        mandatoryAgentAffected: false,
      }),
    ).toMatchObject({
      effectiveFailureMode: 'fail_open',
      checkConclusion: 'success',
      reviewEvent: 'COMMENT',
      blocking: false,
      requiresHuman: true,
    });
    expect(
      mapWorkflowStateToCheck({
        state: 'failed',
        failureMode: 'fail_open',
        mandatoryAgentAffected: false,
      }),
    ).toMatchObject({
      checkConclusion: 'success',
      blocking: false,
      requiresHuman: false,
    });
    expect(
      mapWorkflowStateToCheck({ state: 'changes_requested', failureMode: 'fail_open' }),
    ).toMatchObject({
      checkConclusion: 'failure',
      reviewEvent: 'REQUEST_CHANGES',
      blocking: true,
    });
  });

  it('never passes required incomplete or failed work under fail_open', () => {
    for (const state of ['incomplete', 'failed'] as const) {
      const explicit = mapWorkflowStateToCheck({
        state,
        failureMode: 'fail_open',
        mandatoryAgentAffected: true,
      });
      expect(explicit).toMatchObject({
        requestedFailureMode: 'fail_open',
        effectiveFailureMode: 'fail_closed',
        checkConclusion: state === 'failed' ? 'failure' : 'action_required',
        blocking: true,
      });
      expect(['success', 'neutral']).not.toContain(explicit.checkConclusion);

      // An omitted mandatory flag defaults to affected, so it cannot fail open either.
      const defaulted = mapWorkflowStateToCheck({ state, failureMode: 'fail_open' });
      expect(defaulted).toMatchObject({
        requestedFailureMode: 'fail_open',
        effectiveFailureMode: 'fail_closed',
        checkConclusion: explicit.checkConclusion,
        blocking: true,
      });
    }
  });

  it('keeps required incomplete or failed work non-passing across the full matrix', () => {
    for (const state of ['incomplete', 'failed'] as const) {
      for (const failureMode of FAILURE_MODES) {
        for (const blockingFindingPresent of [false, true]) {
          const result = mapWorkflowStateToCheck({
            state,
            failureMode,
            mandatoryAgentAffected: true,
            blockingFindingPresent,
          });
          expect(result).toMatchObject({
            requestedFailureMode: failureMode,
            effectiveFailureMode: 'fail_closed',
            checkConclusion: state === 'failed' ? 'failure' : 'action_required',
            reviewEvent: 'COMMENT',
            blocking: true,
          });
        }
      }
    }
  });

  it('keeps optional incomplete or failed work on its existing failure-mode path', () => {
    for (const state of ['incomplete', 'failed'] as const) {
      for (const failureMode of FAILURE_MODES) {
        for (const blockingFindingPresent of [false, true]) {
          const result = mapWorkflowStateToCheck({
            state,
            failureMode,
            mandatoryAgentAffected: false,
            blockingFindingPresent,
          });
          // fail_closed stays closed; the other two modes relax optional work only.
          const relaxed = failureMode !== 'fail_closed' && !blockingFindingPresent;
          expect(result).toMatchObject({
            requestedFailureMode: failureMode,
            effectiveFailureMode: failureMode === 'fail_closed' ? 'fail_closed' : 'fail_open',
            checkConclusion: relaxed
              ? 'success'
              : state === 'failed'
                ? 'failure'
                : 'action_required',
            blocking: !relaxed,
          });
        }
      }
    }
  });

  it('blocks only mandatory-affected incomplete/failed work in fail_closed_for_mandatory', () => {
    expect(
      mapWorkflowStateToCheck({
        state: 'incomplete',
        failureMode: 'fail_closed_for_mandatory',
        mandatoryAgentAffected: true,
      }),
    ).toMatchObject({
      effectiveFailureMode: 'fail_closed',
      checkConclusion: 'action_required',
      blocking: true,
    });
    expect(
      mapWorkflowStateToCheck({
        state: 'incomplete',
        failureMode: 'fail_closed_for_mandatory',
        mandatoryAgentAffected: false,
      }),
    ).toMatchObject({
      effectiveFailureMode: 'fail_open',
      checkConclusion: 'success',
      blocking: false,
    });
    expect(
      mapWorkflowStateToCheck({
        state: 'failed',
        failureMode: 'fail_closed_for_mandatory',
        mandatoryAgentAffected: true,
      }),
    ).toMatchObject({
      effectiveFailureMode: 'fail_closed',
      checkConclusion: 'failure',
      blocking: true,
    });
  });

  it('defaults the mandatory flag to fail-closed', () => {
    const result = mapWorkflowStateToCheck({
      state: 'incomplete',
      failureMode: 'fail_closed_for_mandatory',
    });
    expect(result.effectiveFailureMode).toBe('fail_closed');
    expect(result.checkConclusion).toBe('action_required');
    expect(result.blocking).toBe(true);
  });

  it('does not fail-open a dispute or an explicit human review', () => {
    for (const state of ['disputed', 'human_review'] as const) {
      expect(
        mapWorkflowStateToCheck({
          state,
          failureMode: 'fail_open',
          mandatoryAgentAffected: false,
        }),
      ).toMatchObject({
        checkConclusion: 'action_required',
        reviewEvent: 'COMMENT',
        blocking: true,
        requiresHuman: true,
      });
    }
  });

  it('does not fail-open a real blocking finding in an incomplete or failed run', () => {
    for (const state of ['incomplete', 'failed'] as const) {
      for (const mandatoryAgentAffected of [false, true]) {
        expect(
          mapWorkflowStateToCheck({
            state,
            failureMode: 'fail_open',
            mandatoryAgentAffected,
            blockingFindingPresent: true,
          }),
        ).toMatchObject({
          checkConclusion: state === 'failed' ? 'failure' : 'action_required',
          reviewEvent: 'COMMENT',
          blocking: true,
        });
      }
    }
  });

  it('rejects an unknown failure mode', () => {
    expect(() =>
      mapWorkflowStateToCheck({ state: 'incomplete', failureMode: 'sometimes' }),
    ).toThrow();
  });
});
