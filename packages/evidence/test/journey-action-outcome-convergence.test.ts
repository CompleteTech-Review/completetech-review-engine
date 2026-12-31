import { describe, expect, it } from 'vitest';
import {
  JOURNEY_ACTION_OUTCOME_CONVERGENCE_VERSION,
  compareJourneyActionOutcomeConvergence,
  type JourneyActionOutcomeDeclaration,
  type JourneyOutcomeDestination,
} from '../src/journey-action-outcome-convergence.js';

const to = (stateId: string): JourneyOutcomeDestination => ({ kind: 'state', stateId });
const ambiguous = (): JourneyOutcomeDestination => ({ kind: 'ambiguous' });
const action = (
  flowId: string,
  stateId: string,
  actionId: string,
  outcomes: Record<string, JourneyOutcomeDestination>,
  source?: { path: string; line: number },
): JourneyActionOutcomeDeclaration => ({
  flowId,
  stateId,
  actionId,
  ...(source ? { source } : {}),
  outcomes,
});
const snapshot = (...actions: JourneyActionOutcomeDeclaration[]) => ({ complete: true, actions });
const compare = (before: unknown, after: unknown) =>
  compareJourneyActionOutcomeConvergence({ before: before as never, after: after as never });

describe('journey action outcome convergence', () => {
  it('reports newly merged success and validation-failure outcomes with source location', () => {
    const result = compare(
      snapshot(
        action(
          'checkout',
          'payment-form',
          'submit',
          {
            success: to('confirmation'),
            'validation-error': to('payment-errors'),
          },
          { path: 'src/checkout/payment.ts', line: 42 },
        ),
      ),
      snapshot(
        action(
          'checkout',
          'payment-form',
          'submit',
          {
            success: to('payment-errors'),
            'validation-error': to('payment-errors'),
          },
          { path: 'src/checkout/payment.ts', line: 58 },
        ),
      ),
    );
    expect(result).toEqual({
      validatorVersion: JOURNEY_ACTION_OUTCOME_CONVERGENCE_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'outcome-convergence',
          flowId: 'checkout',
          stateId: 'payment-form',
          actionId: 'submit',
          outcomes: ['success', 'validation-error'],
          beforeDestinations: ['confirmation', 'payment-errors'],
          afterDestination: 'payment-errors',
          source: { path: 'src/checkout/payment.ts', line: 58 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('reports all newly merged pairs when three outcomes collapse into one state', () => {
    const result = compare(
      snapshot(
        action('signup', 'details', 'submit', {
          success: to('welcome'),
          'validation-error': to('inline-error'),
          'rate-limited': to('cooldown'),
        }),
      ),
      snapshot(
        action('signup', 'details', 'submit', {
          success: to('fallback'),
          'validation-error': to('fallback'),
          'rate-limited': to('fallback'),
        }),
      ),
    );
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'outcome-convergence',
        flowId: 'signup',
        stateId: 'details',
        actionId: 'submit',
        outcomes: ['rate-limited', 'success'],
        beforeDestinations: ['cooldown', 'welcome'],
        afterDestination: 'fallback',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'outcome-convergence',
        flowId: 'signup',
        stateId: 'details',
        actionId: 'submit',
        outcomes: ['rate-limited', 'validation-error'],
        beforeDestinations: ['cooldown', 'inline-error'],
        afterDestination: 'fallback',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'outcome-convergence',
        flowId: 'signup',
        stateId: 'details',
        actionId: 'submit',
        outcomes: ['success', 'validation-error'],
        beforeDestinations: ['welcome', 'inline-error'],
        afterDestination: 'fallback',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not report pre-existing convergence', () => {
    const result = compare(
      snapshot(
        action('checkout', 'form', 'submit', {
          'network-error': to('retry-banner'),
          'timeout-error': to('retry-banner'),
        }),
      ),
      snapshot(
        action('checkout', 'form', 'submit', {
          'network-error': to('error-summary'),
          'timeout-error': to('error-summary'),
        }),
      ),
    );
    expect(result).toEqual({
      validatorVersion: JOURNEY_ACTION_OUTCOME_CONVERGENCE_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('skips actions missing from the after snapshot', () => {
    const result = compare(
      snapshot(
        action('checkout', 'form', 'legacy-submit', {
          success: to('done'),
          'validation-error': to('errors'),
        }),
      ),
      snapshot(),
    );
    expect(result).toEqual({
      validatorVersion: JOURNEY_ACTION_OUTCOME_CONVERGENCE_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('isolates separate flows that reuse state and action IDs', () => {
    const result = compare(
      snapshot(
        action('checkout', 'form', 'submit', {
          success: to('receipt'),
          error: to('checkout-error'),
        }),
        action('signup', 'form', 'submit', {
          success: to('welcome'),
          error: to('signup-error'),
        }),
      ),
      snapshot(
        action('checkout', 'form', 'submit', {
          success: to('receipt'),
          error: to('checkout-error'),
        }),
        action('signup', 'form', 'submit', {
          success: to('shared'),
          error: to('shared'),
        }),
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'outcome-convergence',
        flowId: 'signup',
        stateId: 'form',
        actionId: 'submit',
        outcomes: ['error', 'success'],
        beforeDestinations: ['signup-error', 'welcome'],
        afterDestination: 'shared',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('marks ambiguous conditional destinations inconclusive without guessing runtime behavior', () => {
    const result = compare(
      snapshot(
        action(
          'checkout',
          'form',
          'submit',
          {
            success: to('done'),
            'validation-error': to('errors'),
            conflict: to('resolve-conflict'),
          },
          { path: 'src/checkout/form.ts', line: 12 },
        ),
      ),
      snapshot(
        action(
          'checkout',
          'form',
          'submit',
          {
            success: to('shared'),
            'validation-error': to('shared'),
            conflict: ambiguous(),
          },
          { path: 'src/checkout/form.ts', line: 19 },
        ),
      ),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.diagnostics).toEqual([
      {
        code: 'inconclusive',
        reason: 'ambiguous-destination',
        flowId: 'checkout',
        stateId: 'form',
        actionId: 'submit',
        outcome: 'conflict',
        source: { path: 'src/checkout/form.ts', line: 19 },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'outcome-convergence',
        flowId: 'checkout',
        stateId: 'form',
        actionId: 'submit',
        outcomes: ['success', 'validation-error'],
        beforeDestinations: ['done', 'errors'],
        afterDestination: 'shared',
        source: { path: 'src/checkout/form.ts', line: 19 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('marks incomplete snapshots inconclusive without reporting convergences', () => {
    const complete = snapshot(action('f', 's', 'a', { success: to('ok'), error: to('err') }));
    expect(compare(complete, { complete: false, actions: [] })).toEqual({
      validatorVersion: JOURNEY_ACTION_OUTCOME_CONVERGENCE_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        { code: 'inconclusive', reason: 'incomplete-snapshot', evidenceLevel: 'model_inferred' },
      ],
    });
  });

  it('rejects malformed, duplicate-action, invalid-source, and oversized inputs', () => {
    const valid = snapshot(action('f', 's', 'a', { success: to('ok') }));
    expect(() => compare(valid, snapshot(action('f', 's', 'a', { ' ': to('ok') })))).toThrow();
    expect(() =>
      compare(
        valid,
        snapshot(
          action('f', 's', 'a', { success: to('ok') }),
          action('f', 's', 'a', { success: to('other') }),
        ),
      ),
    ).toThrow();
    expect(() =>
      compare(
        valid,
        snapshot(action('f', 's', 'a', { success: to('ok') }, { path: '../secret.ts', line: 1 })),
      ),
    ).toThrow();
    expect(() =>
      compare(valid, {
        complete: true,
        actions: Array.from({ length: 5001 }, (_, i) => action('f', 's', `a-${i}`, {})),
      }),
    ).toThrow('invalid or oversized input');
    expect(() =>
      compare(
        valid,
        snapshot(
          action(
            'f',
            's',
            'a',
            Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`o-${i}`, to('d')])),
          ),
        ),
      ),
    ).toThrow('invalid or oversized input');
  });

  it('is deterministic, does not mutate inputs, and caps all evidence at model_inferred', () => {
    const before = snapshot(
      action('z', 's', 'a', { success: to('ok'), error: to('err') }),
      action('a', 's', 'a', { success: to('ok'), error: to('err') }),
    );
    const after = snapshot(
      action('z', 's', 'a', { success: to('same'), error: to('same') }),
      action('a', 's', 'a', { success: to('same'), error: to('same') }),
    );
    const frozen = structuredClone({ before, after });
    const first = compare(before, after);
    const second = compare(before, after);
    expect(first).toEqual(second);
    expect({ before, after }).toEqual(frozen);
    expect(first.evidenceLevel).toBe('model_inferred');
    expect(first.diagnostics.every((item) => item.evidenceLevel === 'model_inferred')).toBe(true);
  });
});
