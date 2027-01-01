import { describe, expect, it } from 'vitest';
import {
  compareJourneyFormValueRetention,
  type JourneyFormInventory,
  type JourneyFormTransition,
} from '../src/journey-form-value-retention.js';

const field = (
  fieldId = 'email',
  retentionExpectation: 'retain' | 'clear' = 'retain',
  label = 'Email',
) => ({
  flowId: 'checkout',
  stepId: 'details',
  actionId: 'submit',
  fieldId,
  label,
  retentionExpectation,
});
const transition = (
  errorExitId: string,
  resetBehavior: 'retained' | 'reset' | 'unknown',
): JourneyFormTransition => ({
  flowId: 'checkout',
  stepId: 'details',
  actionId: 'submit',
  outcome: 'error',
  errorExitId,
  fields: [{ fieldId: 'email', resetBehavior }],
});
const inventory = (
  transitions: readonly JourneyFormTransition[],
  complete = true,
  fields = [field()],
): JourneyFormInventory => ({ complete, fields, transitions });
const compare = (previous: JourneyFormInventory, head: JourneyFormInventory) =>
  compareJourneyFormValueRetention({ previous, head });

describe('journey form value retention', () => {
  it('finds reset regressions independently across multiple error exits', () => {
    const result = compare(
      inventory([transition('declined', 'retained'), transition('timeout', 'retained')]),
      inventory([transition('declined', 'reset'), transition('timeout', 'reset')]),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'retained-value-now-reset',
        flowId: 'checkout',
        stepId: 'details',
        actionId: 'submit',
        errorExitId: 'declined',
        fieldId: 'email',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'retained-value-now-reset',
        flowId: 'checkout',
        stepId: 'details',
        actionId: 'submit',
        errorExitId: 'timeout',
        fieldId: 'email',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('joins by stable field identity when a label changes', () => {
    expect(
      compare(
        inventory([transition('declined', 'retained')]),
        inventory([transition('declined', 'reset')], true, [
          field('email', 'retain', 'Contact address'),
        ]),
      ).diagnostics,
    ).toHaveLength(1);
  });

  it('requires retain expectations and excludes intentional clearing', () => {
    expect(
      compare(
        inventory([transition('declined', 'retained')], true, [field('email', 'clear')]),
        inventory([transition('declined', 'reset')], true, [field('email', 'clear')]),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compare(
        inventory([transition('declined', 'retained')], true, [field('email', 'clear')]),
        inventory([transition('declined', 'reset')]),
      ).diagnostics,
    ).toEqual([]);
  });

  it('distinguishes unknown or newly introduced transitions from confirmed reset', () => {
    expect(
      compare(
        inventory([transition('declined', 'retained')]),
        inventory([transition('declined', 'unknown')]),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compare(
        inventory([transition('declined', 'retained')]),
        inventory([transition('new-exit', 'reset')]),
      ).diagnostics,
    ).toEqual([]);
  });

  it('does not report a reset confined to successful submission', () => {
    const success: JourneyFormTransition = {
      flowId: 'checkout',
      stepId: 'details',
      actionId: 'submit',
      outcome: 'success',
      fields: [{ fieldId: 'email', resetBehavior: 'reset' }],
    };
    expect(
      compare(
        inventory([transition('declined', 'retained'), success]),
        inventory([transition('declined', 'retained'), success]),
      ).diagnostics,
    ).toEqual([]);
  });

  it('makes incomplete inventories inconclusive without partial findings', () => {
    expect(
      compare(
        inventory([transition('declined', 'retained')]),
        inventory([transition('declined', 'reset')], false),
      ),
    ).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
      evidenceLevel: 'model_inferred',
    });
  });

  it('sorts output regardless of inventory order and rejects duplicate identities', () => {
    const prior = inventory([transition('z-exit', 'retained'), transition('a-exit', 'retained')]);
    const head = inventory([transition('a-exit', 'reset'), transition('z-exit', 'reset')]);
    expect(
      compare(prior, head).diagnostics.map((item) =>
        item.code === 'inconclusive' ? '' : item.errorExitId,
      ),
    ).toEqual(['a-exit', 'z-exit']);
    expect(() =>
      compare(inventory([transition('a', 'retained')], true, [field(), field()]), head),
    ).toThrow();
  });

  it('bounds normalized metadata and never returns submitted values', () => {
    const input = inventory([transition('declined', 'retained')]);
    const result = compare(input, inventory([transition('declined', 'reset')]));
    expect(JSON.stringify(result)).not.toContain('submitted');
    expect(() =>
      compare(
        { ...input, fields: Array.from({ length: 10_001 }, (_, i) => field(`f${i}`)) },
        input,
      ),
    ).toThrow();
  });
});
