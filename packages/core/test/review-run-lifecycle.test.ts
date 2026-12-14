import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import {
  InvalidReviewRunTransitionError,
  mapReviewRunNoncompletionToCheck,
  transitionReviewRun,
  type ReviewRunLifecycle,
} from '../src/review-run-lifecycle.js';
import { ReviewFailureModeSchema } from '../src/state-mapping.js';

const runs = {
  admitted: { status: 'admitted', decision: null, reason: null },
  queued: { status: 'queued', decision: null, reason: null },
  running: { status: 'running', decision: null, reason: null },
  blocking: { status: 'completed', decision: 'blocking', reason: null },
  nonBlocking: { status: 'completed', decision: 'non_blocking', reason: null },
  incompleteEvaluation: { status: 'completed', decision: 'incomplete', reason: null },
  failed: { status: 'failed', decision: 'incomplete', reason: 'execution_failed' },
  timedOut: { status: 'failed', decision: 'incomplete', reason: 'execution_timed_out' },
  cancelled: { status: 'cancelled', decision: 'incomplete', reason: 'execution_cancelled' },
  blocked: { status: 'blocked', decision: 'incomplete', reason: 'execution_incomplete' },
} as const satisfies Record<string, ReviewRunLifecycle>;

const admittedMoves = ['queued', 'running', 'failed', 'timedOut', 'cancelled'];
const queuedMoves = ['running', 'failed', 'timedOut', 'cancelled'];
const runningMoves = [
  'blocking',
  'nonBlocking',
  'incompleteEvaluation',
  'failed',
  'timedOut',
  'cancelled',
  'blocked',
];
const forwardMoves = new Map([
  ['admitted', admittedMoves],
  ['queued', queuedMoves],
  ['running', runningMoves],
]);

const transitionCases = Object.entries(runs).flatMap(([from, current]) =>
  Object.entries(runs).map(([to, proposed]) => ({
    from,
    to,
    current,
    proposed,
    accepted: from === to || forwardMoves.get(from)?.includes(to) === true,
  })),
);

describe('transitionReviewRun', () => {
  it.each(transitionCases)('$from -> $to (accepted: $accepted)', (testCase) => {
    const { current, proposed, accepted } = testCase;
    if (accepted) {
      expect(transitionReviewRun(current, { ...proposed })).toEqual(proposed);
    } else {
      expect(() => transitionReviewRun(current, proposed)).toThrow(InvalidReviewRunTransitionError);
    }
  });

  it('returns detached, frozen values for forward transitions and replay', () => {
    const proposed = { ...runs.timedOut };
    const terminal = transitionReviewRun(runs.running, proposed);
    expect(terminal).not.toBe(proposed);
    expect(Object.isFrozen(terminal)).toBe(true);
    expect(Object.isFrozen(proposed)).toBe(false);
    const replay = transitionReviewRun(terminal, { ...proposed });
    expect(replay).toEqual(terminal);
    expect(Object.isFrozen(replay)).toBe(true);
  });

  it.each([
    ['missing decision', { status: 'completed', reason: null }],
    ['pending decision', { ...runs.running, decision: 'non_blocking' }],
    ['failed execution with a policy decision', { ...runs.failed, decision: 'blocking' }],
    ['timeout marked as completion', { ...runs.nonBlocking, reason: runs.timedOut.reason }],
    ['cancellation with the wrong reason', { ...runs.cancelled, reason: runs.failed.reason }],
    ['separate transport status', { ...runs.nonBlocking, transportStatus: 'completed' }],
    ['unsupported state', { ...runs.running, status: 'verifying' }],
    ['unknown state', { ...runs.running, status: 'not_found' }],
  ])('rejects %s as either input', (_name, invalid) => {
    expect(() => transitionReviewRun(invalid, runs.timedOut)).toThrow(ZodError);
    expect(() => transitionReviewRun(runs.running, invalid)).toThrow(ZodError);
  });
});

describe('mapReviewRunNoncompletionToCheck', () => {
  const checks = [
    { run: runs.failed, conclusion: 'failure' },
    { run: runs.timedOut, conclusion: 'failure' },
    { run: runs.cancelled, conclusion: 'action_required' },
    { run: runs.blocked, conclusion: 'action_required' },
  ] as const;

  it.each(checks)('keeps $run.reason nonpassing under all failure modes', ({ run, conclusion }) => {
    for (const failureMode of [undefined, ...ReviewFailureModeSchema.options]) {
      expect(mapReviewRunNoncompletionToCheck(run, failureMode)).toMatchObject({
        requestedFailureMode: failureMode ?? 'fail_closed',
        effectiveFailureMode: 'fail_closed',
        checkConclusion: conclusion,
        reviewEvent: 'COMMENT',
        blocking: true,
      });
    }
  });

  it.each([runs.queued, runs.nonBlocking, runs.incompleteEvaluation])(
    'rejects $status/$decision as a noncompletion projection',
    (run) => {
      expect(() => mapReviewRunNoncompletionToCheck(run, 'fail_open')).toThrow(ZodError);
    },
  );
});
