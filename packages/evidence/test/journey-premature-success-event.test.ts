import { describe, expect, it } from 'vitest';
import {
  compareJourneyPrematureSuccessEvents,
  JOURNEY_PREMATURE_SUCCESS_EVENT_VERSION,
  type JourneyNonSuccessTerminal,
  type JourneyPrematureSuccessEventInput,
  type JourneyPrematureSuccessFlow,
  type JourneyPrematureSuccessInventory,
  type JourneyPrematureSuccessTransition,
} from '../src/journey-premature-success-event.js';

const edge = (
  stateId: string,
  actionId: string,
  nextStateId: string,
  emittedEvents?: readonly string[],
): JourneyPrematureSuccessTransition => ({
  stateId,
  actionId,
  nextStateId,
  ...(emittedEvents !== undefined ? { emittedEvents } : {}),
});

const cancelled = (stateId: string): JourneyNonSuccessTerminal => ({
  stateId,
  kind: 'cancelled',
});

const failed = (stateId: string): JourneyNonSuccessTerminal => ({
  stateId,
  kind: 'failed',
});

const flow = (
  flowId: string,
  startStateId: string,
  successTerminals: readonly string[],
  nonSuccessTerminals: readonly JourneyNonSuccessTerminal[],
  transitions: readonly JourneyPrematureSuccessTransition[],
  complete = true,
): JourneyPrematureSuccessFlow => ({
  flowId,
  complete,
  startStateId,
  successTerminals,
  nonSuccessTerminals,
  transitions,
});

const inventory = (
  flows: readonly JourneyPrematureSuccessFlow[],
  complete = true,
): JourneyPrematureSuccessInventory => ({
  complete,
  flows,
});

const run = (input: JourneyPrematureSuccessEventInput) =>
  compareJourneyPrematureSuccessEvents(input);

describe('journey premature success event', () => {
  it('detects a success event newly emitted on the final edge to a non-success terminal', () => {
    const before = inventory([
      flow(
        'checkout',
        'cart',
        ['order_confirmed'],
        [cancelled('order_cancelled')],
        [
          edge('cart', 'pay', 'order_confirmed', ['checkout_completed']),
          edge('cart', 'abort', 'order_cancelled', []),
        ],
      ),
    ]);
    const after = inventory([
      flow(
        'checkout',
        'cart',
        ['order_confirmed'],
        [cancelled('order_cancelled')],
        [
          edge('cart', 'pay', 'order_confirmed', ['checkout_completed']),
          edge('cart', 'abort', 'order_cancelled', ['checkout_completed']),
        ],
      ),
    ]);

    expect(run({ event: 'checkout_completed', before, after })).toEqual({
      validatorVersion: JOURNEY_PREMATURE_SUCCESS_EVENT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'premature-success-event',
          flowId: 'checkout',
          event: 'checkout_completed',
          terminalStateId: 'order_cancelled',
          terminalKind: 'cancelled',
          witnessPath: [
            {
              stateId: 'cart',
              actionId: 'abort',
              nextStateId: 'order_cancelled',
              emitsEvent: true,
            },
          ],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('tracks emission through a retry loop and terminates on non-emitting cycles', () => {
    const before = inventory([
      flow(
        'payment',
        'attempt',
        ['paid'],
        [failed('payment_failed')],
        [
          edge('attempt', 'charge', 'paid', ['purchase']),
          edge('attempt', 'retry_wait', 'retrying', []),
          edge('retrying', 'retry', 'attempt', []),
          edge('attempt', 'give_up', 'payment_failed', []),
        ],
      ),
    ]);
    const after = inventory([
      flow(
        'payment',
        'attempt',
        ['paid'],
        [failed('payment_failed')],
        [
          edge('attempt', 'charge', 'paid', ['purchase']),
          edge('attempt', 'retry_wait', 'retrying', ['purchase']),
          edge('retrying', 'retry', 'attempt', []),
          edge('attempt', 'give_up', 'payment_failed', []),
          edge('attempt', 'refresh', 'attempt', []),
        ],
      ),
    ]);

    const result = run({ event: 'purchase', before, after });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'premature-success-event',
        flowId: 'payment',
        event: 'purchase',
        terminalStateId: 'payment_failed',
        terminalKind: 'failed',
        witnessPath: [
          { stateId: 'attempt', actionId: 'retry_wait', nextStateId: 'retrying', emitsEvent: true },
          { stateId: 'retrying', actionId: 'retry', nextStateId: 'attempt', emitsEvent: false },
          {
            stateId: 'attempt',
            actionId: 'give_up',
            nextStateId: 'payment_failed',
            emitsEvent: false,
          },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not flag a branch that eventually succeeds and stops searching at terminals', () => {
    const before = inventory([
      flow(
        'checkout',
        'cart',
        ['order_confirmed'],
        [failed('order_failed')],
        [
          edge('cart', 'submit', 'processing', []),
          edge('processing', 'confirm', 'order_confirmed', ['checkout_completed']),
          edge('processing', 'decline', 'order_failed', []),
        ],
      ),
    ]);
    const after = inventory([
      flow(
        'checkout',
        'cart',
        ['order_confirmed'],
        [failed('order_failed')],
        [
          edge('cart', 'submit', 'processing', []),
          edge('processing', 'confirm', 'order_confirmed', ['checkout_completed']),
          // Outgoing edge past a success terminal must not be traversed.
          edge('order_confirmed', 'late_error', 'order_failed', []),
          edge('processing', 'decline', 'order_failed', []),
        ],
      ),
    ]);

    expect(run({ event: 'checkout_completed', before, after })).toEqual({
      validatorVersion: JOURNEY_PREMATURE_SUCCESS_EVENT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('distinguishes a shared state reached both with and without emission', () => {
    const before = inventory([
      flow(
        'checkout',
        'start',
        ['done'],
        [failed('failed')],
        [
          edge('start', 'a_clean', 'shared', []),
          edge('start', 'b_clean', 'shared', []),
          edge('shared', 'finish', 'failed', []),
        ],
      ),
    ]);
    const after = inventory([
      flow(
        'checkout',
        'start',
        ['done'],
        [failed('failed')],
        [
          edge('start', 'a_clean', 'shared', []),
          edge('start', 'b_emits', 'shared', ['purchase']),
          edge('shared', 'finish', 'failed', []),
        ],
      ),
    ]);

    const result = run({ event: 'purchase', before, after });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'premature-success-event',
        flowId: 'checkout',
        event: 'purchase',
        terminalStateId: 'failed',
        terminalKind: 'failed',
        witnessPath: [
          { stateId: 'start', actionId: 'b_emits', nextStateId: 'shared', emitsEvent: true },
          { stateId: 'shared', actionId: 'finish', nextStateId: 'failed', emitsEvent: false },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('returns the shortest deterministic witness regardless of input transition order', () => {
    const before = inventory([
      flow(
        'checkout',
        'start',
        ['done'],
        [cancelled('cancelled')],
        [
          edge('start', 'step', 'mid', []),
          edge('mid', 'abort', 'cancelled', []),
          edge('start', 'direct_a', 'cancelled', []),
          edge('start', 'direct_b', 'cancelled', []),
        ],
      ),
    ]);
    const afterA = inventory([
      flow(
        'checkout',
        'start',
        ['done'],
        [cancelled('cancelled')],
        [
          edge('start', 'step', 'mid', ['purchase']),
          edge('mid', 'abort', 'cancelled', []),
          edge('start', 'direct_b', 'cancelled', ['purchase']),
          edge('start', 'direct_a', 'cancelled', ['purchase']),
        ],
      ),
    ]);
    const afterB = inventory([
      flow(
        'checkout',
        'start',
        ['done'],
        [cancelled('cancelled')],
        [
          edge('start', 'direct_a', 'cancelled', ['purchase']),
          edge('start', 'direct_b', 'cancelled', ['purchase']),
          edge('start', 'step', 'mid', ['purchase']),
          edge('mid', 'abort', 'cancelled', []),
        ],
      ),
    ]);

    const resultA = run({ event: 'purchase', before, after: afterA });
    const resultB = run({ event: 'purchase', before, after: afterB });
    expect(resultA).toEqual(resultB);
    expect(resultA.diagnostics[0]).toMatchObject({
      code: 'premature-success-event',
      witnessPath: [
        { stateId: 'start', actionId: 'direct_a', nextStateId: 'cancelled', emitsEvent: true },
      ],
    });
  });

  it('keeps unrelated flows isolated and ignores terminals missing from the baseline', () => {
    const before = inventory([
      flow(
        'checkout',
        'start',
        ['done'],
        [failed('aborted')],
        [edge('start', 'submit', 'aborted', [])],
      ),
      flow(
        'subscription',
        'start',
        ['done'],
        [failed('aborted')],
        [edge('start', 'submit', 'aborted', [])],
      ),
    ]);
    const after = inventory([
      flow(
        'checkout',
        'start',
        ['done'],
        [failed('aborted'), failed('new_aborted')],
        [
          edge('start', 'submit', 'aborted', []),
          edge('start', 'new_fail', 'new_aborted', ['order_placed']),
        ],
      ),
      flow(
        'subscription',
        'start',
        ['done'],
        [failed('aborted')],
        [edge('start', 'submit', 'aborted', ['order_placed'])],
      ),
      flow(
        'unmatched_new_flow',
        'start',
        ['done'],
        [failed('aborted')],
        [edge('start', 'submit', 'aborted', ['order_placed'])],
      ),
    ]);

    const result = run({ event: 'order_placed', before, after });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'premature-success-event',
        flowId: 'subscription',
        event: 'order_placed',
        terminalStateId: 'aborted',
        terminalKind: 'failed',
        witnessPath: [
          { stateId: 'start', actionId: 'submit', nextStateId: 'aborted', emitsEvent: true },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not re-flag a premature success event that already existed in the baseline', () => {
    const existing = inventory([
      flow(
        'checkout',
        'cart',
        ['done'],
        [cancelled('cancelled')],
        [edge('cart', 'abort', 'cancelled', ['purchase'])],
      ),
    ]);

    expect(run({ event: 'purchase', before: existing, after: existing })).toEqual({
      validatorVersion: JOURNEY_PREMATURE_SUCCESS_EVENT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('reports unavailable emission inventories and incomplete inputs as inconclusive', () => {
    const completeFlow = flow(
      'checkout',
      'cart',
      ['done'],
      [failed('failed')],
      [edge('cart', 'abort', 'failed', [])],
    );
    const missingEmissions = flow(
      'checkout',
      'cart',
      ['done'],
      [failed('failed')],
      [edge('cart', 'abort', 'failed')],
    );

    expect(
      run({
        event: 'purchase',
        before: inventory([completeFlow]),
        after: inventory([missingEmissions]),
      }),
    ).toEqual({
      validatorVersion: JOURNEY_PREMATURE_SUCCESS_EVENT_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'missing-emissions',
          flowId: 'checkout',
          stateId: 'cart',
          actionId: 'abort',
          nextStateId: 'failed',
          evidenceLevel: 'model_inferred',
        },
      ],
    });

    expect(
      run({
        event: 'purchase',
        before: inventory([completeFlow], false),
        after: inventory([completeFlow]),
      }),
    ).toEqual({
      validatorVersion: JOURNEY_PREMATURE_SUCCESS_EVENT_VERSION,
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

    expect(
      run({
        event: 'purchase',
        before: inventory([completeFlow]),
        after: inventory([
          flow('checkout', 'cart', ['done'], [failed('failed')], completeFlow.transitions, false),
        ]),
      }),
    ).toEqual({
      validatorVersion: JOURNEY_PREMATURE_SUCCESS_EVENT_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'incomplete-flow',
          flowId: 'checkout',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('rejects malformed input, conflicting terminals, duplicates, and oversized graphs', () => {
    const valid = inventory([
      flow('checkout', 'cart', ['done'], [failed('failed')], [edge('cart', 'abort', 'failed', [])]),
    ]);

    expect(() => run({ event: '', before: valid, after: valid })).toThrow();
    expect(() =>
      run({
        event: 'purchase',
        before: inventory([
          flow('checkout', 'cart', ['done'], [failed('done')], [edge('cart', 'go', 'done', [])]),
        ]),
        after: valid,
      }),
    ).toThrow(/duplicate/);
    expect(() =>
      run({
        event: 'purchase',
        before: inventory([
          flow(
            'checkout',
            'cart',
            ['done'],
            [{ stateId: 'failed', kind: 'unknown' as 'failed' }],
            [edge('cart', 'abort', 'failed', [])],
          ),
        ]),
        after: valid,
      }),
    ).toThrow(/terminal kind/);
    expect(() =>
      run({
        event: 'purchase',
        before: inventory([
          flow(
            'checkout',
            'cart',
            ['done'],
            [failed('failed')],
            [edge('cart', 'abort', 'failed', []), edge('cart', 'abort', 'failed', ['purchase'])],
          ),
        ]),
        after: valid,
      }),
    ).toThrow(/duplicate/);
    expect(() =>
      run({
        event: 'purchase',
        before: inventory([
          flow(
            'checkout',
            's0',
            ['done'],
            [failed('failed')],
            Array.from({ length: 5_001 }, (_, i) => edge(`s${i}`, 'step', `s${i + 1}`, [])),
          ),
        ]),
        after: valid,
      }),
    ).toThrow(/oversized/);
  });
});
