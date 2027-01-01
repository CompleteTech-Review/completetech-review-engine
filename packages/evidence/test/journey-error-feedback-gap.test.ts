import { describe, expect, it } from 'vitest';
import {
  JOURNEY_ERROR_FEEDBACK_GAP_VERSION,
  compareJourneyErrorFeedbackGaps,
  type JourneyErrorFeedbackInventory,
  type JourneyErrorFeedbackState,
  type JourneyErrorFeedbackTransition,
} from '../src/journey-error-feedback-gap.js';

const state = (
  flowId: string,
  stateId: string,
  overrides: Partial<JourneyErrorFeedbackState> = {},
): JourneyErrorFeedbackState => ({
  flowId,
  stateId,
  editable: false,
  errorFeedback: [],
  ...overrides,
});

const submit = (
  flowId: string,
  from: string,
  to: string,
  actionId: string,
  line: number,
  outcome: 'error' | 'other' = 'error',
  path = `src/${flowId}/Form.tsx`,
): JourneyErrorFeedbackTransition => ({
  flowId,
  from,
  to,
  actionId,
  kind: 'submit',
  outcome,
  source: { path, line },
});

const auto = (
  flowId: string,
  from: string,
  to: string,
  actionId: string,
): JourneyErrorFeedbackTransition => ({
  flowId,
  from,
  to,
  actionId,
  kind: 'automatic',
});

const inventory = (
  states: readonly JourneyErrorFeedbackState[],
  transitions: readonly JourneyErrorFeedbackTransition[],
  complete = true,
): JourneyErrorFeedbackInventory => ({
  complete,
  states,
  transitions,
});

const compare = (before: unknown, after: unknown) =>
  compareJourneyErrorFeedbackGaps({ before: before as never, after: after as never });

describe('journey error feedback gap', () => {
  it('reports a newly reachable silent branch next to a correctly announced branch', () => {
    const before = inventory(
      [
        state('checkout', 'form', { editable: true }),
        state('checkout', 'announced-error', { editable: true, errorFeedback: ['inline-banner'] }),
      ],
      [submit('checkout', 'form', 'announced-error', 'submit-order', 40)],
    );
    const after = inventory(
      [
        state('checkout', 'form', { editable: true }),
        state('checkout', 'announced-error', { editable: true, errorFeedback: ['inline-banner'] }),
        state('checkout', 'reset-pending', { editable: false }),
      ],
      [
        submit('checkout', 'form', 'announced-error', 'submit-order', 40),
        submit('checkout', 'form', 'reset-pending', 'submit-order', 52),
        auto('checkout', 'reset-pending', 'form', 'reset'),
      ],
    );

    const result = compare(before, after);

    expect(result).toEqual({
      validatorVersion: JOURNEY_ERROR_FEEDBACK_GAP_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'error-feedback-gap',
          flowId: 'checkout',
          actionId: 'submit-order',
          submitSource: { path: 'src/checkout/Form.tsx', line: 52 },
          witnessPath: ['form', 'reset-pending', 'form'],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('stops tracking a pending error when an intermediate state declares feedback', () => {
    const before = inventory(
      [
        state('signup', 'form', { editable: true }),
        state('signup', 'validating', { errorFeedback: ['toast'] }),
      ],
      [submit('signup', 'form', 'validating', 'create-account', 18)],
    );
    const after = inventory(
      [
        state('signup', 'form', { editable: true }),
        state('signup', 'validating', { errorFeedback: ['toast'] }),
        state('signup', 'cleanup'),
      ],
      [
        submit('signup', 'form', 'validating', 'create-account', 18),
        auto('signup', 'validating', 'cleanup', 'finish'),
        auto('signup', 'cleanup', 'form', 'return'),
      ],
    );

    expect(compare(before, after)).toEqual({
      validatorVersion: JOURNEY_ERROR_FEEDBACK_GAP_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('handles recovery cycles without looping and finds the shortest silent exit', () => {
    const before = inventory(
      [
        state('billing', 'form', { editable: true }),
        state('billing', 'retry-check', { errorFeedback: ['alert'] }),
      ],
      [submit('billing', 'form', 'retry-check', 'pay', 31)],
    );
    const after = inventory(
      [
        state('billing', 'form', { editable: true }),
        state('billing', 'retry-a'),
        state('billing', 'retry-b'),
        state('billing', 'dead-loop-a'),
        state('billing', 'dead-loop-b'),
      ],
      [
        submit('billing', 'form', 'retry-a', 'pay', 31),
        auto('billing', 'retry-a', 'retry-b', 'tick'),
        auto('billing', 'retry-b', 'retry-a', 'loop'),
        auto('billing', 'retry-b', 'form', 'recover'),
        submit('billing', 'form', 'dead-loop-a', 'cancel', 60),
        auto('billing', 'dead-loop-a', 'dead-loop-b', 'tick'),
        auto('billing', 'dead-loop-b', 'dead-loop-a', 'loop'),
      ],
    );

    const result = compare(before, after);

    expect(result).toEqual({
      validatorVersion: JOURNEY_ERROR_FEEDBACK_GAP_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'error-feedback-gap',
          flowId: 'billing',
          actionId: 'pay',
          submitSource: { path: 'src/billing/Form.tsx', line: 31 },
          witnessPath: ['form', 'retry-a', 'retry-b', 'form'],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('reports no gap for a repaired flow or a pre-existing silent gap', () => {
    const repaired = compare(
      inventory(
        [state('profile', 'edit', { editable: true }), state('profile', 'reset')],
        [submit('profile', 'edit', 'reset', 'save', 10), auto('profile', 'reset', 'edit', 'back')],
      ),
      inventory(
        [
          state('profile', 'edit', { editable: true }),
          state('profile', 'reset', { errorFeedback: ['inline-error'] }),
        ],
        [submit('profile', 'edit', 'reset', 'save', 10), auto('profile', 'reset', 'edit', 'back')],
      ),
    );
    expect(repaired.status).toBe('complete');
    expect(repaired.diagnostics).toEqual([]);

    const preexisting = compare(
      inventory(
        [state('profile', 'edit', { editable: true })],
        [submit('profile', 'edit', 'edit', 'save', 10)],
      ),
      inventory(
        [state('profile', 'edit', { editable: true })],
        [submit('profile', 'edit', 'edit', 'save', 12)],
      ),
    );
    expect(preexisting.status).toBe('complete');
    expect(preexisting.diagnostics).toEqual([]);
  });

  it('does not infer error feedback visibility from state names or text', () => {
    const before = inventory(
      [
        state('login', 'form', { editable: true }),
        state('login', 'error-banner', { editable: true, errorFeedback: ['declared-banner'] }),
      ],
      [submit('login', 'form', 'error-banner', 'sign-in', 22)],
    );
    const after = inventory(
      [
        state('login', 'form', { editable: true }),
        state('login', 'error-banner', { editable: true, errorFeedback: [] }),
      ],
      [submit('login', 'form', 'error-banner', 'sign-in', 25)],
    );

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'error-feedback-gap',
        flowId: 'login',
        actionId: 'sign-in',
        submitSource: { path: 'src/login/Form.tsx', line: 25 },
        witnessPath: ['form', 'error-banner'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('marks unknown feedback facts and incomplete inventories inconclusive', () => {
    const incomplete = compare(
      inventory([state('a', 's', { editable: true })], []),
      inventory([state('a', 's', { editable: true })], [], false),
    );
    expect(incomplete).toEqual({
      validatorVersion: JOURNEY_ERROR_FEEDBACK_GAP_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'incomplete-inventory',
          evidenceLevel: 'model_inferred',
        },
      ],
    });

    const unknownAfter = compare(
      inventory(
        [
          state('checkout', 'form', { editable: true }),
          state('checkout', 'err', { errorFeedback: ['banner'] }),
        ],
        [submit('checkout', 'form', 'err', 'submit', 14)],
      ),
      inventory(
        [
          state('checkout', 'form', { editable: true }),
          state('checkout', 'dynamic-err', { editable: true, feedbackKnowledge: 'unknown' }),
        ],
        [submit('checkout', 'form', 'dynamic-err', 'submit', 19)],
      ),
    );
    expect(unknownAfter).toEqual({
      validatorVersion: JOURNEY_ERROR_FEEDBACK_GAP_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'unknown-feedback',
          flowId: 'checkout',
          actionId: 'submit',
          submitSource: { path: 'src/checkout/Form.tsx', line: 19 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });

    const unknownBefore = compare(
      inventory(
        [
          state('checkout', 'form', { editable: true }),
          state('checkout', 'dynamic-err', { editable: true, feedbackKnowledge: 'unknown' }),
        ],
        [submit('checkout', 'form', 'dynamic-err', 'submit', 14)],
      ),
      inventory(
        [
          state('checkout', 'form', { editable: true }),
          state('checkout', 'silent-err', { editable: true }),
        ],
        [submit('checkout', 'form', 'silent-err', 'submit', 21)],
      ),
    );
    expect(unknownBefore.status).toBe('inconclusive');
    expect(unknownBefore.diagnostics).toEqual([
      {
        code: 'inconclusive',
        reason: 'unknown-feedback',
        flowId: 'checkout',
        actionId: 'submit',
        submitSource: { path: 'src/checkout/Form.tsx', line: 21 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('still reports a definite silent branch when a sibling branch has unknown feedback', () => {
    const before = inventory(
      [
        state('checkout', 'form', { editable: true }),
        state('checkout', 'announced', { errorFeedback: ['inline'] }),
      ],
      [submit('checkout', 'form', 'announced', 'submit', 10)],
    );
    const after = inventory(
      [
        state('checkout', 'form', { editable: true }),
        state('checkout', 'unknown-node', { editable: true, feedbackKnowledge: 'unknown' }),
        state('checkout', 'silent-node', { editable: true }),
      ],
      [
        submit('checkout', 'form', 'unknown-node', 'submit', 15),
        submit('checkout', 'form', 'silent-node', 'submit', 20),
      ],
    );

    expect(compare(before, after)).toEqual({
      validatorVersion: JOURNEY_ERROR_FEEDBACK_GAP_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'error-feedback-gap',
          flowId: 'checkout',
          actionId: 'submit',
          submitSource: { path: 'src/checkout/Form.tsx', line: 20 },
          witnessPath: ['form', 'silent-node'],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('returns one deterministic shortest witness per action, distinguishes flows, and does not mutate inputs', () => {
    const before = inventory(
      [
        state('z-flow', 'form', { editable: true }),
        state('z-flow', 'ok-err', { errorFeedback: ['msg'] }),
        state('a-flow', 'form', { editable: true }),
        state('a-flow', 'ok-err', { errorFeedback: ['msg'] }),
      ],
      [
        submit('z-flow', 'form', 'ok-err', 'save', 10),
        submit('a-flow', 'form', 'ok-err', 'save', 10),
      ],
    );
    const after = inventory(
      [
        state('z-flow', 'form', { editable: true }),
        state('z-flow', 'long-1'),
        state('z-flow', 'long-2'),
        state('z-flow', 'short'),
        state('a-flow', 'form', { editable: true }),
        state('a-flow', 'direct', { editable: true }),
      ],
      [
        submit('z-flow', 'form', 'long-1', 'save', 30),
        auto('z-flow', 'long-1', 'long-2', 'step'),
        auto('z-flow', 'long-2', 'form', 'step'),
        submit('z-flow', 'form', 'short', 'save', 40),
        auto('z-flow', 'short', 'form', 'step'),
        submit('a-flow', 'form', 'direct', 'save', 15),
      ],
    );
    const snapshot = structuredClone({ before, after });

    const first = compare(before, after);
    const second = compare(
      inventory([...before.states].reverse(), [...before.transitions].reverse()),
      inventory([...after.states].reverse(), [...after.transitions].reverse()),
    );

    expect(first).toEqual(second);
    expect({ before, after }).toEqual(snapshot);
    expect(first.evidenceLevel).toBe('model_inferred');
    expect(first.diagnostics).toEqual([
      {
        code: 'error-feedback-gap',
        flowId: 'a-flow',
        actionId: 'save',
        submitSource: { path: 'src/a-flow/Form.tsx', line: 15 },
        witnessPath: ['form', 'direct'],
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'error-feedback-gap',
        flowId: 'z-flow',
        actionId: 'save',
        submitSource: { path: 'src/z-flow/Form.tsx', line: 40 },
        witnessPath: ['form', 'short', 'form'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('rejects malformed, duplicate, dangling, and oversized inputs even when incomplete', () => {
    const valid = inventory([state('f', 's', { editable: true })], []);

    expect(() => compare(valid, inventory([state('f', 's'), state('f', 's')], []))).toThrow(
      'invalid journey error feedback state',
    );
    expect(() =>
      compare(valid, inventory([state('f', 's', { errorFeedback: [' '] })], [])),
    ).toThrow('invalid journey error feedback state');
    expect(() =>
      compare(valid, inventory([state('f', 's', { feedbackKnowledge: 'maybe' as never })], [])),
    ).toThrow('invalid journey error feedback state');
    expect(() =>
      compare(
        valid,
        inventory(
          [state('f', 's', { editable: true })],
          [
            {
              flowId: 'f',
              from: 's',
              to: 's',
              actionId: 'submit',
              kind: 'submit',
              outcome: 'error',
            },
          ],
        ),
      ),
    ).toThrow('invalid journey error feedback transition');
    expect(() =>
      compare(valid, inventory([state('f', 's')], [submit('f', 's', 'missing', 'a', 1)])),
    ).toThrow('invalid journey error feedback transition');
    expect(() =>
      compare(
        valid,
        inventory([state('f', 's')], [submit('f', 's', 's', 'a', 1, 'error', '../secret.tsx')]),
      ),
    ).toThrow('invalid journey error feedback transition');
    expect(() =>
      compare(
        valid,
        inventory(
          [state('f', 's')],
          [submit('f', 's', 's', 'a', 1), submit('f', 's', 's', 'a', 2)],
        ),
      ),
    ).toThrow('invalid journey error feedback transition');
    expect(() =>
      compare(
        valid,
        inventory(
          Array.from({ length: 5001 }, (_, i) => state('f', `s-${i}`)),
          [],
        ),
      ),
    ).toThrow('invalid or oversized input');
    expect(() => compare(inventory([], [], false), inventory([state('f', ' ')], []))).toThrow(
      'invalid journey error feedback state',
    );
  });
});
