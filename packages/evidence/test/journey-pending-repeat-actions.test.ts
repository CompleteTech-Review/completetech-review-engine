import { describe, expect, it } from 'vitest';
import {
  JOURNEY_PENDING_REPEAT_ACTIONS_VERSION,
  compareJourneyPendingRepeatActions,
  type JourneyPendingRepeatActionInventory,
  type JourneyPendingRepeatActionRecord,
} from '../src/journey-pending-repeat-actions.js';
import type {
  JourneyFeedbackInventory,
  JourneyPendingState,
} from '../src/journey-transition-feedback.js';

const state = (
  flowId: string,
  stepId: string,
  overrides: Partial<JourneyPendingState> = {},
): JourneyPendingState => ({
  flowId,
  stepId,
  loadingIndicators: [],
  progressFeedback: [],
  disabledRepeatActions: [],
  ...overrides,
});

const inventory = (
  states: readonly JourneyPendingState[],
  complete = true,
): JourneyFeedbackInventory => ({
  complete,
  states,
});

const action = (
  flowId: string,
  stepId: string,
  actionId: string,
  disabled: boolean | 'unknown',
  overrides: Partial<JourneyPendingRepeatActionRecord> = {},
): JourneyPendingRepeatActionRecord => ({
  flowId,
  stepId,
  actionId,
  disabled,
  ...overrides,
});

const retained = (
  actions: readonly JourneyPendingRepeatActionRecord[],
  complete = true,
): JourneyPendingRepeatActionInventory => ({
  complete,
  actions,
});

const compare = (before: unknown, after: unknown, retainedActions: unknown) =>
  compareJourneyPendingRepeatActions({
    before: before as never,
    after: after as never,
    retainedActions: retainedActions as never,
  });

describe('journey pending repeat actions', () => {
  it('emits one model_inferred observation when a spinner remains visible but protection is partially lost', () => {
    const result = compare(
      inventory([
        state('checkout', 'submit-order', {
          loadingIndicators: ['spinner'],
          disabledRepeatActions: ['submit', 'retry'],
          source: { path: 'src/checkout/Submit.tsx', line: 40 },
        }),
      ]),
      inventory([
        state('checkout', 'submit-order', {
          loadingIndicators: ['spinner'],
          disabledRepeatActions: ['retry'],
          source: { path: 'src/checkout/Submit.tsx', line: 48 },
        }),
      ]),
      retained([
        action('checkout', 'submit-order', 'submit', false, {
          source: { path: 'src/checkout/Submit.tsx', line: 52 },
        }),
        action('checkout', 'submit-order', 'retry', true),
      ]),
    );

    expect(result).toEqual({
      validatorVersion: JOURNEY_PENDING_REPEAT_ACTIONS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      observations: [
        {
          code: 'repeat-action-reenabled-while-pending',
          flowId: 'checkout',
          stepId: 'submit-order',
          actionId: 'submit',
          source: { path: 'src/checkout/Submit.tsx', line: 52 },
          afterLoadingIndicators: ['spinner'],
          afterProgressFeedback: [],
          duplicateSubmissionConfirmed: false,
          evidenceLevel: 'model_inferred',
        },
      ],
      diagnostics: [],
    });
  });

  it('emits one observation per newly enabled repeat action across multiple actions', () => {
    const result = compare(
      inventory([
        state('billing', 'pay', {
          progressFeedback: ['progress-bar'],
          disabledRepeatActions: ['confirm', 'retry', 'save'],
          source: { path: 'src/billing/Pay.tsx', line: 10 },
        }),
      ]),
      inventory([
        state('billing', 'pay', {
          loadingIndicators: ['loading-message'],
          disabledRepeatActions: ['save'],
          source: { path: 'src/billing/Pay.tsx', line: 22 },
        }),
      ]),
      retained([
        action('billing', 'pay', 'retry', false),
        action('billing', 'pay', 'confirm', false),
        action('billing', 'pay', 'save', true),
      ]),
    );

    expect(result.status).toBe('complete');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.observations).toEqual([
      {
        code: 'repeat-action-reenabled-while-pending',
        flowId: 'billing',
        stepId: 'pay',
        actionId: 'confirm',
        source: { path: 'src/billing/Pay.tsx', line: 22 },
        afterLoadingIndicators: ['loading-message'],
        afterProgressFeedback: [],
        duplicateSubmissionConfirmed: false,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'repeat-action-reenabled-while-pending',
        flowId: 'billing',
        stepId: 'pay',
        actionId: 'retry',
        source: { path: 'src/billing/Pay.tsx', line: 22 },
        afterLoadingIndicators: ['loading-message'],
        afterProgressFeedback: [],
        duplicateSubmissionConfirmed: false,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not flag removed or renamed actions or newly added enabled actions', () => {
    const result = compare(
      inventory([
        state('checkout', 'pay', {
          loadingIndicators: ['spinner'],
          disabledRepeatActions: ['legacy-submit', 'old-retry'],
        }),
      ]),
      inventory([
        state('checkout', 'pay', {
          loadingIndicators: ['spinner'],
          disabledRepeatActions: [],
        }),
      ]),
      retained([
        // Renamed action not present in before.disabledRepeatActions.
        action('checkout', 'pay', 'confirm-payment', false),
      ]),
    );

    expect(result).toEqual({
      validatorVersion: JOURNEY_PENDING_REPEAT_ACTIONS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      observations: [],
      diagnostics: [],
    });
  });

  it('does not infer duplicate submissions from configuration alone', () => {
    const result = compare(
      inventory([
        state('checkout', 'submit', {
          loadingIndicators: ['spinner'],
          disabledRepeatActions: [],
        }),
      ]),
      inventory([
        state('checkout', 'submit', {
          loadingIndicators: ['spinner'],
          disabledRepeatActions: [],
        }),
      ]),
      retained([action('checkout', 'submit', 'submit', false)]),
    );

    expect(result.status).toBe('complete');
    expect(result.observations).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('distinguishes identical step and action names across different flows', () => {
    const result = compare(
      inventory([
        state('checkout', 'submit', {
          loadingIndicators: ['spinner'],
          disabledRepeatActions: ['confirm'],
          source: { path: 'src/checkout/Submit.tsx', line: 10 },
        }),
        state('signup', 'submit', {
          loadingIndicators: ['spinner'],
          disabledRepeatActions: ['confirm'],
          source: { path: 'src/signup/Submit.tsx', line: 14 },
        }),
      ]),
      inventory([
        state('checkout', 'submit', {
          loadingIndicators: ['spinner'],
          disabledRepeatActions: ['confirm'],
          source: { path: 'src/checkout/Submit.tsx', line: 12 },
        }),
        state('signup', 'submit', {
          loadingIndicators: ['spinner'],
          disabledRepeatActions: [],
          source: { path: 'src/signup/Submit.tsx', line: 18 },
        }),
      ]),
      retained([
        action('checkout', 'submit', 'confirm', true),
        action('signup', 'submit', 'confirm', false),
      ]),
    );

    expect(result.status).toBe('complete');
    expect(result.observations).toEqual([
      {
        code: 'repeat-action-reenabled-while-pending',
        flowId: 'signup',
        stepId: 'submit',
        actionId: 'confirm',
        source: { path: 'src/signup/Submit.tsx', line: 18 },
        afterLoadingIndicators: ['spinner'],
        afterProgressFeedback: [],
        duplicateSubmissionConfirmed: false,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('marks unknown dynamic state or unresolved action disabled state inconclusive', () => {
    const unknownState = compare(
      inventory([
        state('checkout', 'pay', {
          loadingIndicators: ['spinner'],
          disabledRepeatActions: ['submit'],
          source: { path: 'src/checkout/Pay.tsx', line: 11 },
        }),
      ]),
      inventory([
        state('checkout', 'pay', {
          loadingIndicators: ['spinner'],
          dynamicPresentation: 'unknown',
          source: { path: 'src/checkout/Pay.tsx', line: 15 },
        }),
      ]),
      retained([action('checkout', 'pay', 'submit', false)]),
    );

    expect(unknownState).toEqual({
      validatorVersion: JOURNEY_PENDING_REPEAT_ACTIONS_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      observations: [],
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'unknown-dynamic-state',
          flowId: 'checkout',
          stepId: 'pay',
          source: { path: 'src/checkout/Pay.tsx', line: 15 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });

    const unknownAction = compare(
      inventory([
        state('checkout', 'pay', {
          loadingIndicators: ['spinner'],
          disabledRepeatActions: ['submit'],
        }),
      ]),
      inventory([
        state('checkout', 'pay', {
          loadingIndicators: ['spinner'],
          source: { path: 'src/checkout/Pay.tsx', line: 20 },
        }),
      ]),
      retained([action('checkout', 'pay', 'submit', 'unknown')]),
    );

    expect(unknownAction).toEqual({
      validatorVersion: JOURNEY_PENDING_REPEAT_ACTIONS_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      observations: [],
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'unknown-dynamic-state',
          flowId: 'checkout',
          stepId: 'pay',
          actionId: 'submit',
          source: { path: 'src/checkout/Pay.tsx', line: 20 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('marks conflicting disabled state between after inventory and retainedActions inconclusive', () => {
    const result = compare(
      inventory([
        state('checkout', 'pay', {
          loadingIndicators: ['spinner'],
          disabledRepeatActions: ['submit'],
        }),
      ]),
      inventory([
        state('checkout', 'pay', {
          loadingIndicators: ['spinner'],
          disabledRepeatActions: ['submit'],
          source: { path: 'src/checkout/Pay.tsx', line: 30 },
        }),
      ]),
      retained([action('checkout', 'pay', 'submit', false)]),
    );

    expect(result).toEqual({
      validatorVersion: JOURNEY_PENDING_REPEAT_ACTIONS_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      observations: [],
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'conflicting-action-state',
          flowId: 'checkout',
          stepId: 'pay',
          actionId: 'submit',
          source: { path: 'src/checkout/Pay.tsx', line: 30 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('marks partial or incomplete inventories inconclusive without emitting observations', () => {
    const incompleteRetained = compare(
      inventory([
        state('checkout', 'pay', {
          loadingIndicators: ['spinner'],
          disabledRepeatActions: ['submit'],
        }),
      ]),
      inventory([
        state('checkout', 'pay', {
          loadingIndicators: ['spinner'],
        }),
      ]),
      retained([action('checkout', 'pay', 'submit', false)], false),
    );

    expect(incompleteRetained).toEqual({
      validatorVersion: JOURNEY_PENDING_REPEAT_ACTIONS_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      observations: [],
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'incomplete-inventory',
          evidenceLevel: 'model_inferred',
        },
      ],
    });

    const incompleteAfter = compare(
      inventory([
        state('checkout', 'pay', {
          loadingIndicators: ['spinner'],
          disabledRepeatActions: ['submit'],
        }),
      ]),
      inventory([], false),
      retained([]),
    );

    expect(incompleteAfter.status).toBe('inconclusive');
    expect(incompleteAfter.observations).toEqual([]);
    expect(incompleteAfter.diagnostics).toEqual([
      {
        code: 'inconclusive',
        reason: 'incomplete-inventory',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('skips states that lost visible feedback or were removed', () => {
    const result = compare(
      inventory([
        state('checkout', 'pay', {
          loadingIndicators: ['spinner'],
          disabledRepeatActions: ['submit'],
        }),
        state('checkout', 'removed', {
          loadingIndicators: ['spinner'],
          disabledRepeatActions: ['submit'],
        }),
      ]),
      inventory([
        state('checkout', 'pay', {
          disabledRepeatActions: [],
        }),
      ]),
      retained([
        action('checkout', 'pay', 'submit', false),
        action('checkout', 'removed', 'submit', false),
      ]),
    );

    expect(result.status).toBe('complete');
    expect(result.observations).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('preserves before source only when head sources are omitted', () => {
    const result = compare(
      inventory([
        state('onboarding', 'verify', {
          loadingIndicators: ['spinner'],
          disabledRepeatActions: ['resend'],
          source: { path: 'src/onboarding/Verify.tsx', line: 17 },
        }),
      ]),
      inventory([
        state('onboarding', 'verify', {
          loadingIndicators: ['spinner'],
        }),
      ]),
      retained([action('onboarding', 'verify', 'resend', false)]),
    );

    expect(result.observations[0]?.source).toEqual({
      path: 'src/onboarding/Verify.tsx',
      line: 17,
    });
  });

  it('rejects duplicate identities, malformed fields, invalid sources, and oversized inputs', () => {
    const validBefore = inventory([
      state('f', 's', { loadingIndicators: ['spinner'], disabledRepeatActions: ['submit'] }),
    ]);
    const validAfter = inventory([state('f', 's', { loadingIndicators: ['spinner'] })]);
    const validRetained = retained([action('f', 's', 'submit', false)]);

    expect(() =>
      compare(inventory([state('f', 's'), state('f', 's')]), validAfter, validRetained),
    ).toThrow('invalid journey pending state');
    expect(() =>
      compare(validBefore, inventory([state('f', 's'), state('f', 's')]), validRetained),
    ).toThrow('invalid journey pending state');
    expect(() =>
      compare(
        validBefore,
        validAfter,
        retained([action('f', 's', 'submit', false), action('f', 's', 'submit', true)]),
      ),
    ).toThrow('invalid journey pending repeat action');
    expect(() =>
      compare(validBefore, validAfter, retained([action('f', 's', ' ', false)])),
    ).toThrow('invalid journey pending repeat action');
    expect(() =>
      compare(validBefore, validAfter, retained([action('f', 's', 'submit', 'maybe' as never)])),
    ).toThrow('invalid journey pending repeat action');
    expect(() =>
      compare(
        validBefore,
        validAfter,
        retained([
          action('f', 's', 'submit', false, { source: { path: '../secret.ts', line: 1 } }),
        ]),
      ),
    ).toThrow('invalid journey pending repeat action');
    expect(() =>
      compare(
        validBefore,
        validAfter,
        retained(
          Array.from({ length: 10_001 }, (_, index) => action('f', 's', `action-${index}`, false)),
        ),
      ),
    ).toThrow('invalid or oversized input');
    // Still validates all inventories even when one is incomplete.
    expect(() =>
      compare(inventory([], false), validAfter, retained([action('f', 's', ' ', false)])),
    ).toThrow('invalid journey pending repeat action');
  });

  it('is deterministic, ignores input order, does not mutate inputs, and caps evidence at model_inferred', () => {
    const before = inventory([
      state('z-flow', 'step-1', {
        loadingIndicators: ['spinner', 'spinner'],
        disabledRepeatActions: ['retry', 'submit', 'retry'],
      }),
      state('a-flow', 'step-1', {
        progressFeedback: ['percent-complete'],
        disabledRepeatActions: ['save'],
      }),
    ]);
    const after = inventory([
      state('a-flow', 'step-1', {
        progressFeedback: ['percent-complete'],
      }),
      state('z-flow', 'step-1', {
        loadingIndicators: ['spinner'],
      }),
    ]);
    const actions = retained([
      action('z-flow', 'step-1', 'submit', false),
      action('a-flow', 'step-1', 'save', false),
      action('z-flow', 'step-1', 'retry', false),
    ]);
    const snapshot = structuredClone({ before, after, actions });

    const first = compare(before, after, actions);
    const second = compare(
      inventory([...before.states].reverse()),
      inventory([...after.states].reverse()),
      retained([...actions.actions].reverse()),
    );

    expect(first).toEqual(second);
    expect({ before, after, actions }).toEqual(snapshot);
    expect(first.evidenceLevel).toBe('model_inferred');
    expect(first.observations.map((o) => `${o.flowId}/${o.stepId}/${o.actionId}`)).toEqual([
      'a-flow/step-1/save',
      'z-flow/step-1/retry',
      'z-flow/step-1/submit',
    ]);
    expect(first.observations.every((o) => o.evidenceLevel === 'model_inferred')).toBe(true);
    expect(first.observations.every((o) => o.duplicateSubmissionConfirmed === false)).toBe(true);
  });
});
