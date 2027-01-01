import { describe, expect, it } from 'vitest';
import {
  JOURNEY_VALIDATION_FOCUS_VERSION,
  compareJourneyValidationFocus,
  type JourneyValidationFocusObservation,
  type JourneyValidationFocusRevision,
} from '../src/journey-validation-focus.js';

const observation = (
  overrides: Partial<JourneyValidationFocusObservation> = {},
): JourneyValidationFocusObservation => ({
  journeyId: 'checkout',
  formId: 'billing',
  submitId: 'submit',
  failure: 'failed',
  controls: [
    { id: 'email', invalid: true, visible: true, editable: true },
    { id: 'postal', invalid: true, visible: true, editable: true },
  ],
  focus: { kind: 'control', controlId: 'email' },
  ...overrides,
});
const revision = (
  ...observations: JourneyValidationFocusObservation[]
): JourneyValidationFocusRevision => ({ observations });

describe('journey validation focus', () => {
  it('flags a retargeted focus outside the eligible invalid controls and retains source locations', () => {
    const previous = revision(observation());
    const head = revision(
      observation({
        focus: { kind: 'control', controlId: 'other' },
        submitSource: { path: 'apps/web/checkout.tsx', line: 18 },
        focusSource: { path: 'apps/web/checkout.tsx', line: 23, column: 5 },
      }),
    );
    expect(compareJourneyValidationFocus({ previous, head })).toEqual({
      version: JOURNEY_VALIDATION_FOCUS_VERSION,
      findings: [
        {
          code: 'validation-focus-lost',
          journeyId: 'checkout',
          formId: 'billing',
          submitId: 'submit',
          previousTarget: 'email',
          headTarget: 'other',
          submitSource: { path: 'apps/web/checkout.tsx', line: 18 },
          focusSource: { path: 'apps/web/checkout.tsx', line: 23, column: 5 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('flags newly hidden and disabled targets, but requires the previous target to be actionable', () => {
    for (const changed of [
      { id: 'email', invalid: true, visible: false, editable: true },
      { id: 'email', invalid: true, visible: true, editable: false },
    ]) {
      const result = compareJourneyValidationFocus({
        previous: revision(observation()),
        head: revision(
          observation({
            controls: [changed, { id: 'postal', invalid: true, visible: true, editable: true }],
          }),
        ),
      });
      expect(result.findings[0]?.headTarget).toBe('email');
    }
    const noOldValidTarget = compareJourneyValidationFocus({
      previous: revision(
        observation({ controls: [{ id: 'email', invalid: true, visible: false, editable: true }] }),
      ),
      head: revision(observation({ focus: { kind: 'control', controlId: 'other' } })),
    });
    expect(noOldValidTarget.findings).toEqual([]);
  });

  it('scopes same field names to their form and detects only the matching form change', () => {
    const oldA = observation({
      formId: 'formA',
      controls: [{ id: 'email', invalid: true, visible: true, editable: true }],
    });
    const oldB = observation({
      formId: 'formB',
      controls: [{ id: 'email', invalid: true, visible: true, editable: true }],
    });
    const newA = observation({
      formId: 'formA',
      controls: [{ id: 'email', invalid: true, visible: true, editable: false }],
    });
    const result = compareJourneyValidationFocus({
      previous: revision(oldA, oldB),
      head: revision(newA, oldB),
    });
    expect(result.findings.map((finding) => finding.formId)).toEqual(['formA']);
  });

  it('accepts summary navigation when a link reaches an eligible invalid control', () => {
    const result = compareJourneyValidationFocus({
      previous: revision(observation()),
      head: revision(
        observation({ focus: { kind: 'summary', linkControlIds: ['postal', 'email'] } }),
      ),
    });
    expect(result.findings).toEqual([]);
  });

  it('is stable when observations, controls, and summary links are reordered', () => {
    const old = observation({ focus: { kind: 'summary', linkControlIds: ['email', 'postal'] } });
    const changed = observation({
      focus: { kind: 'summary', linkControlIds: ['postal', 'email'] },
      controls: [...old.controls].reverse(),
    });
    const same = compareJourneyValidationFocus({
      previous: revision(old),
      head: revision(changed),
    });
    expect(same.findings).toEqual([]);
  });

  it('keeps missing focus observations inconclusive and ignores non-failed or unknown submissions', () => {
    const withFocus = observation();
    const { focus: _focus, ...withoutFocus } = withFocus;
    for (const head of [
      withoutFocus,
      observation({ failure: 'not_failed' }),
      observation({ failure: 'unknown' }),
    ]) {
      expect(
        compareJourneyValidationFocus({ previous: revision(observation()), head: revision(head) })
          .findings,
      ).toEqual([]);
    }
  });

  it('flags a summary with no eligible link after a correct prior destination', () => {
    const result = compareJourneyValidationFocus({
      previous: revision(observation()),
      head: revision(observation({ focus: { kind: 'summary', linkControlIds: ['missing'] } })),
    });
    expect(result.findings[0]?.headTarget).toBe('summary');
  });

  it('rejects malformed, duplicate, and unsafe source inputs', () => {
    const invalid = [
      () => compareJourneyValidationFocus(null as never),
      () =>
        compareJourneyValidationFocus({
          previous: revision(),
          head: { observations: 'bad' } as never,
        }),
      () =>
        compareJourneyValidationFocus({
          previous: revision(),
          head: revision(observation(), observation()),
        }),
      () =>
        compareJourneyValidationFocus({
          previous: revision(),
          head: revision(observation({ submitSource: { path: '../secret.ts', line: 1 } })),
        }),
      () =>
        compareJourneyValidationFocus({
          previous: revision(),
          head: revision(
            observation({
              controls: [{ id: 'x', invalid: 1 as never, visible: true, editable: true }],
            }),
          ),
        }),
    ];
    for (const invoke of invalid) expect(invoke).toThrow('invalid normalized input');
  });
});
