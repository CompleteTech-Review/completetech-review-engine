import { describe, expect, it } from 'vitest';
import {
  JOURNEY_TRANSITION_FEEDBACK_VERSION,
  compareJourneyTransitionFeedback,
  type JourneyFeedbackInventory,
  type JourneyPendingState,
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

const compare = (before: unknown, after: unknown) =>
  compareJourneyTransitionFeedback({ before: before as never, after: after as never });

describe('journey transition feedback', () => {
  it('allows a progress bar replaced by a loading message', () => {
    const result = compare(
      inventory([
        state('checkout', 'submit-order', {
          progressFeedback: ['progress-bar'],
          disabledRepeatActions: ['submit'],
          source: { path: 'src/checkout/Submit.tsx', line: 42 },
        }),
      ]),
      inventory([
        state('checkout', 'submit-order', {
          loadingIndicators: ['loading-message'],
          disabledRepeatActions: ['submit'],
          source: { path: 'src/checkout/Submit.tsx', line: 45 },
        }),
      ]),
    );

    expect(result).toEqual({
      validatorVersion: JOURNEY_TRANSITION_FEEDBACK_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('reports a missing indicator even when submission remains disabled', () => {
    const result = compare(
      inventory([
        state('checkout', 'submit-order', {
          loadingIndicators: ['spinner'],
          disabledRepeatActions: ['submit'],
          source: { path: 'src/checkout/Submit.tsx', line: 40 },
        }),
      ]),
      inventory([
        state('checkout', 'submit-order', {
          disabledRepeatActions: ['submit'],
          source: { path: 'src/checkout/Submit.tsx', line: 48 },
        }),
      ]),
    );

    expect(result).toEqual({
      validatorVersion: JOURNEY_TRANSITION_FEEDBACK_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'lost-progress-feedback',
          flowId: 'checkout',
          stepId: 'submit-order',
          source: { path: 'src/checkout/Submit.tsx', line: 48 },
          beforeLoadingIndicators: ['spinner'],
          beforeProgressFeedback: [],
          beforeDisabledRepeatActions: ['submit'],
          afterDisabledRepeatActions: ['submit'],
          repeatActionTreatment: 'disabled',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('distinguishes identical step IDs across different flows', () => {
    const result = compare(
      inventory([
        state('checkout', 'submit', {
          loadingIndicators: ['spinner'],
          source: { path: 'src/checkout/Pay.tsx', line: 12 },
        }),
        state('signup', 'submit', {
          progressFeedback: ['step-progress'],
          source: { path: 'src/signup/Create.tsx', line: 20 },
        }),
      ]),
      inventory([
        state('checkout', 'submit', {
          loadingIndicators: ['spinner'],
          source: { path: 'src/checkout/Pay.tsx', line: 12 },
        }),
        state('signup', 'submit', {
          source: { path: 'src/signup/Create.tsx', line: 25 },
        }),
      ]),
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'lost-progress-feedback',
        flowId: 'signup',
        stepId: 'submit',
        source: { path: 'src/signup/Create.tsx', line: 25 },
        beforeLoadingIndicators: [],
        beforeProgressFeedback: ['step-progress'],
        beforeDisabledRepeatActions: [],
        afterDisabledRepeatActions: [],
        repeatActionTreatment: 'none-declared',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('tracks repeat action changes separately when the last visible signal is lost', () => {
    const partial = compare(
      inventory([
        state('billing', 'save', {
          loadingIndicators: ['spinner'],
          disabledRepeatActions: ['save', 'cancel'],
        }),
      ]),
      inventory([
        state('billing', 'save', {
          disabledRepeatActions: ['save'],
        }),
      ]),
    );
    expect(partial.diagnostics[0]).toMatchObject({
      code: 'lost-progress-feedback',
      beforeDisabledRepeatActions: ['cancel', 'save'],
      afterDisabledRepeatActions: ['save'],
      repeatActionTreatment: 'partially-disabled',
      evidenceLevel: 'model_inferred',
    });

    const reenabled = compare(
      inventory([
        state('billing', 'save', {
          progressFeedback: ['percent-complete'],
          disabledRepeatActions: ['save'],
        }),
      ]),
      inventory([state('billing', 'save')]),
    );
    expect(reenabled.diagnostics[0]).toMatchObject({
      code: 'lost-progress-feedback',
      beforeDisabledRepeatActions: ['save'],
      afterDisabledRepeatActions: [],
      repeatActionTreatment: 'no-longer-disabled',
      evidenceLevel: 'model_inferred',
    });

    const newlyDisabled = compare(
      inventory([
        state('billing', 'save', {
          progressFeedback: ['percent-complete'],
          disabledRepeatActions: [],
        }),
      ]),
      inventory([
        state('billing', 'save', {
          disabledRepeatActions: ['save'],
        }),
      ]),
    );
    expect(newlyDisabled.diagnostics[0]).toMatchObject({
      code: 'lost-progress-feedback',
      beforeDisabledRepeatActions: [],
      afterDisabledRepeatActions: ['save'],
      repeatActionTreatment: 'newly-disabled',
      evidenceLevel: 'model_inferred',
    });
  });

  it('retains before source when after omits a source reference', () => {
    const result = compare(
      inventory([
        state('onboarding', 'verify', {
          loadingIndicators: ['spinner'],
          source: { path: 'src/onboarding/Verify.tsx', line: 17 },
        }),
      ]),
      inventory([state('onboarding', 'verify')]),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'lost-progress-feedback',
        flowId: 'onboarding',
        stepId: 'verify',
        source: { path: 'src/onboarding/Verify.tsx', line: 17 },
        beforeLoadingIndicators: ['spinner'],
        beforeProgressFeedback: [],
        beforeDisabledRepeatActions: [],
        afterDisabledRepeatActions: [],
        repeatActionTreatment: 'none-declared',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not report loss when an alternate indicator remains or a step is removed', () => {
    const result = compare(
      inventory([
        state('checkout', 'pay', {
          loadingIndicators: ['spinner', 'inline-status'],
          progressFeedback: ['progress-bar'],
        }),
        state('checkout', 'legacy-step', {
          loadingIndicators: ['spinner'],
        }),
      ]),
      inventory([
        state('checkout', 'pay', {
          loadingIndicators: ['inline-status'],
        }),
        state('checkout', 'new-step', {}),
      ]),
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('does not report loss for a state that already lacked visible feedback before', () => {
    const result = compare(
      inventory([
        state('checkout', 'wait', {
          disabledRepeatActions: ['submit'],
        }),
      ]),
      inventory([
        state('checkout', 'wait', {
          disabledRepeatActions: ['submit'],
        }),
      ]),
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('marks incomplete inventories inconclusive without reporting losses', () => {
    const result = compare(
      inventory([
        state('checkout', 'pay', {
          loadingIndicators: ['spinner'],
        }),
      ]),
      inventory([], false),
    );

    expect(result).toEqual({
      validatorVersion: JOURNEY_TRANSITION_FEEDBACK_VERSION,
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
  });

  it('marks unknown dynamic presentation inconclusive instead of reporting a definite loss', () => {
    const result = compare(
      inventory([
        state('checkout', 'pay', {
          progressFeedback: ['progress-bar'],
          source: { path: 'src/checkout/Pay.tsx', line: 30 },
        }),
      ]),
      inventory([
        state('checkout', 'pay', {
          dynamicPresentation: 'unknown',
          source: { path: 'src/checkout/Pay.tsx', line: 33 },
        }),
      ]),
    );

    expect(result).toEqual({
      validatorVersion: JOURNEY_TRANSITION_FEEDBACK_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'unknown-dynamic-presentation',
          flowId: 'checkout',
          stepId: 'pay',
          source: { path: 'src/checkout/Pay.tsx', line: 33 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('rejects duplicate flow/step records, malformed fields, invalid sources, and oversized inputs', () => {
    const valid = inventory([state('f', 's', { loadingIndicators: ['spinner'] })]);

    expect(() => compare(valid, inventory([state('f', 's'), state('f', 's')]))).toThrow(
      'invalid journey pending state',
    );
    expect(() =>
      compare(valid, inventory([state('f', 's', { loadingIndicators: [' '] })])),
    ).toThrow('invalid journey pending state');
    expect(() =>
      compare(valid, inventory([state('f', 's', { source: { path: '../secret.ts', line: 1 } })])),
    ).toThrow('invalid journey pending state');
    expect(() =>
      compare(valid, inventory([state('f', 's', { source: { path: 'src/a.ts', line: 0 } })])),
    ).toThrow('invalid journey pending state');
    expect(() =>
      compare(valid, inventory([state('f', 's', { dynamicPresentation: 'maybe' as never })])),
    ).toThrow('invalid journey pending state');
    expect(() =>
      compare(
        valid,
        inventory(Array.from({ length: 5001 }, (_, index) => state('f', `step-${index}`))),
      ),
    ).toThrow('invalid or oversized input');
    // Still validates both sides even when one inventory is incomplete.
    expect(() => compare(inventory([], false), inventory([state('f', ' ')]))).toThrow(
      'invalid journey pending state',
    );
  });

  it('is deterministic, ignores order and duplicate signal names, does not mutate inputs, and caps evidence at model_inferred', () => {
    const before = inventory([
      state('z-flow', 'step-1', {
        loadingIndicators: ['spinner', 'spinner'],
        progressFeedback: ['step-2', 'step-1'],
        disabledRepeatActions: ['retry', 'submit', 'retry'],
      }),
      state('a-flow', 'step-1', {
        loadingIndicators: ['message'],
      }),
    ]);
    const after = inventory([
      state('a-flow', 'step-1'),
      state('z-flow', 'step-1', {
        disabledRepeatActions: ['submit', 'retry'],
      }),
    ]);
    const snapshot = structuredClone({ before, after });

    const first = compare(before, after);
    const second = compare(
      inventory([...before.states].reverse()),
      inventory([...after.states].reverse()),
    );

    expect(first).toEqual(second);
    expect({ before, after }).toEqual(snapshot);
    expect(first.evidenceLevel).toBe('model_inferred');
    expect(first.diagnostics.map((d) => ('flowId' in d ? d.flowId : ''))).toEqual([
      'a-flow',
      'z-flow',
    ]);
    expect(first.diagnostics[1]).toMatchObject({
      beforeProgressFeedback: ['step-1', 'step-2'],
      beforeDisabledRepeatActions: ['retry', 'submit'],
      afterDisabledRepeatActions: ['retry', 'submit'],
      repeatActionTreatment: 'disabled',
    });
    expect(first.diagnostics.every((item) => item.evidenceLevel === 'model_inferred')).toBe(true);
  });
});
