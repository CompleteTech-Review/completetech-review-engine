import { describe, expect, it } from 'vitest';
import {
  compareJourneyEventPathCoverage,
  JOURNEY_EVENT_PATH_COVERAGE_VERSION,
  type JourneyEventPathCoverageInput,
  type JourneyEventPathFlow,
  type JourneyEventPathInventory,
  type JourneyEventPathTransition,
} from '../src/journey-event-path-coverage.js';

const edge = (
  stateId: string,
  actionId: string,
  nextStateId: string,
  emittedEvents?: readonly string[],
): JourneyEventPathTransition => ({
  stateId,
  actionId,
  nextStateId,
  ...(emittedEvents !== undefined ? { emittedEvents } : {}),
});

const flow = (
  flowId: string,
  startStateId: string,
  successTerminals: readonly string[],
  transitions: readonly JourneyEventPathTransition[],
  complete = true,
): JourneyEventPathFlow => ({
  flowId,
  complete,
  startStateId,
  successTerminals,
  transitions,
});

const inventory = (
  flows: readonly JourneyEventPathFlow[],
  complete = true,
): JourneyEventPathInventory => ({
  complete,
  flows,
});

const run = (input: JourneyEventPathCoverageInput) => compareJourneyEventPathCoverage(input);

describe('journey event path coverage', () => {
  it('detects a newly bypassable event in a branching checkout flow with a stable path', () => {
    const before = inventory([
      flow(
        'checkout',
        'cart',
        ['order_confirmed'],
        [
          edge('cart', 'choose_card', 'card_payment', []),
          edge('cart', 'choose_wallet', 'wallet_payment', []),
          edge('card_payment', 'submit', 'order_confirmed', ['checkout_completed']),
          edge('wallet_payment', 'submit', 'order_confirmed', ['checkout_completed']),
        ],
      ),
    ]);
    const after = inventory([
      flow(
        'checkout',
        'cart',
        ['order_confirmed'],
        [
          edge('cart', 'choose_wallet', 'wallet_payment', []),
          edge('cart', 'choose_card', 'card_payment', []),
          edge('card_payment', 'submit', 'order_confirmed', ['checkout_completed']),
          edge('wallet_payment', 'submit', 'order_confirmed', []),
        ],
      ),
    ]);

    const result = run({ event: 'checkout_completed', before, after });
    expect(result).toEqual({
      validatorVersion: JOURNEY_EVENT_PATH_COVERAGE_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'event-bypassable',
          flowId: 'checkout',
          event: 'checkout_completed',
          terminalStateId: 'order_confirmed',
          bypassPath: [
            { stateId: 'cart', actionId: 'choose_wallet', nextStateId: 'wallet_payment' },
            { stateId: 'wallet_payment', actionId: 'submit', nextStateId: 'order_confirmed' },
          ],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('produces the same bypass path regardless of input transition order', () => {
    const before = inventory([
      flow('checkout', 'cart', ['done'], [edge('cart', 'pay', 'done', ['purchase'])]),
    ]);
    const afterA = inventory([
      flow(
        'checkout',
        'cart',
        ['done'],
        [edge('cart', 'express_b', 'done', []), edge('cart', 'express_a', 'done', [])],
      ),
    ]);
    const afterB = inventory([
      flow(
        'checkout',
        'cart',
        ['done'],
        [edge('cart', 'express_a', 'done', []), edge('cart', 'express_b', 'done', [])],
      ),
    ]);

    const resultA = run({ event: 'purchase', before, after: afterA });
    const resultB = run({ event: 'purchase', before, after: afterB });
    expect(resultA).toEqual(resultB);
    expect(resultA.diagnostics[0]).toMatchObject({
      code: 'event-bypassable',
      bypassPath: [{ stateId: 'cart', actionId: 'express_a', nextStateId: 'done' }],
    });
  });

  it('handles self-loops without hanging or including loops in the bypass path', () => {
    const before = inventory([
      flow(
        'checkout',
        'cart',
        ['done'],
        [edge('cart', 'refresh', 'cart', []), edge('cart', 'pay', 'done', ['purchase'])],
      ),
    ]);
    const after = inventory([
      flow(
        'checkout',
        'cart',
        ['done'],
        [
          edge('cart', 'refresh', 'cart', []),
          edge('cart', 'pay', 'done', []),
          edge('done', 'receipt', 'done', []),
        ],
      ),
    ]);

    const result = run({ event: 'purchase', before, after });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'event-bypassable',
        flowId: 'checkout',
        event: 'purchase',
        terminalStateId: 'done',
        bypassPath: [{ stateId: 'cart', actionId: 'pay', nextStateId: 'done' }],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not flag relocation of an event to an earlier common step', () => {
    const before = inventory([
      flow(
        'checkout',
        'cart',
        ['done'],
        [
          edge('cart', 'to_card', 'card', []),
          edge('cart', 'to_wallet', 'wallet', []),
          edge('card', 'submit', 'done', ['purchase']),
          edge('wallet', 'submit', 'done', ['purchase']),
        ],
      ),
    ]);
    const after = inventory([
      flow(
        'checkout',
        'cart',
        ['done'],
        [
          edge('cart', 'begin_checkout', 'review', ['purchase']),
          edge('review', 'to_card', 'card', []),
          edge('review', 'to_wallet', 'wallet', []),
          edge('card', 'submit', 'done', []),
          edge('wallet', 'submit', 'done', []),
        ],
      ),
    ]);

    const result = run({ event: 'purchase', before, after });
    expect(result).toEqual({
      validatorVersion: JOURNEY_EVENT_PATH_COVERAGE_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('ignores an unreachable terminal and an outcome that was not reachable before', () => {
    const before = inventory([
      flow(
        'checkout',
        'cart',
        ['done', 'unreachable_done'],
        [
          edge('cart', 'pay', 'done', ['purchase']),
          edge('isolated', 'finish', 'unreachable_done', ['purchase']),
        ],
      ),
    ]);
    const after = inventory([
      flow(
        'checkout',
        'cart',
        ['done', 'unreachable_done', 'new_done'],
        [
          edge('cart', 'pay', 'done', ['purchase']),
          edge('isolated', 'finish', 'unreachable_done', []),
          edge('cart', 'alt', 'new_done', []),
        ],
      ),
    ]);

    const result = run({ event: 'purchase', before, after });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('ignores an outcome where the event was already avoidable before', () => {
    const before = inventory([
      flow(
        'checkout',
        'cart',
        ['done'],
        [edge('cart', 'card', 'done', ['purchase']), edge('cart', 'cash', 'done', [])],
      ),
    ]);
    const after = inventory([
      flow(
        'checkout',
        'cart',
        ['done'],
        [edge('cart', 'card', 'done', []), edge('cart', 'cash', 'done', [])],
      ),
    ]);

    const result = run({ event: 'purchase', before, after });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps two flows sharing action names isolated from one another', () => {
    const before = inventory([
      flow(
        'checkout',
        'start',
        ['confirmed'],
        [edge('start', 'submit', 'confirmed', ['order_placed'])],
      ),
      flow(
        'subscription',
        'start',
        ['confirmed'],
        [edge('start', 'submit', 'confirmed', ['order_placed'])],
      ),
    ]);
    const after = inventory([
      flow(
        'checkout',
        'start',
        ['confirmed'],
        [edge('start', 'submit', 'confirmed', ['order_placed'])],
      ),
      flow('subscription', 'start', ['confirmed'], [edge('start', 'submit', 'confirmed', [])]),
    ]);

    const result = run({ event: 'order_placed', before, after });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'event-bypassable',
        flowId: 'subscription',
        event: 'order_placed',
        terminalStateId: 'confirmed',
        bypassPath: [{ stateId: 'start', actionId: 'submit', nextStateId: 'confirmed' }],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('distinguishes missing emission inventories from known empty sets', () => {
    const knownEmpty = inventory([
      flow(
        'checkout',
        'cart',
        ['done'],
        [edge('cart', 'prepare', 'review', []), edge('review', 'pay', 'done', ['purchase'])],
      ),
    ]);
    const knownEmptyAfter = inventory([
      flow(
        'checkout',
        'cart',
        ['done'],
        [edge('cart', 'prepare', 'review', []), edge('review', 'pay', 'done', [])],
      ),
    ]);
    const missing = inventory([
      flow(
        'checkout',
        'cart',
        ['done'],
        [edge('cart', 'prepare', 'review'), edge('review', 'pay', 'done', [])],
      ),
    ]);

    const emptyResult = run({ event: 'purchase', before: knownEmpty, after: knownEmptyAfter });
    expect(emptyResult.status).toBe('complete');
    expect(emptyResult.diagnostics).toHaveLength(1);
    expect(emptyResult.diagnostics[0]).toMatchObject({ code: 'event-bypassable' });

    const missingResult = run({ event: 'purchase', before: knownEmpty, after: missing });
    expect(missingResult.status).toBe('inconclusive');
    expect(missingResult.diagnostics).toEqual([
      {
        code: 'inconclusive',
        reason: 'missing-emissions',
        flowId: 'checkout',
        stateId: 'cart',
        actionId: 'prepare',
        nextStateId: 'review',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports incomplete inventories and incomplete flows as inconclusive', () => {
    const completeFlow = flow(
      'checkout',
      'cart',
      ['done'],
      [edge('cart', 'pay', 'done', ['purchase'])],
    );

    expect(
      run({
        event: 'purchase',
        before: inventory([completeFlow], false),
        after: inventory([completeFlow]),
      }),
    ).toEqual({
      validatorVersion: JOURNEY_EVENT_PATH_COVERAGE_VERSION,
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
        after: inventory([flow('checkout', 'cart', ['done'], completeFlow.transitions, false)]),
      }),
    ).toEqual({
      validatorVersion: JOURNEY_EVENT_PATH_COVERAGE_VERSION,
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

  it('rejects malformed input, duplicates, and oversized graphs', () => {
    const valid = inventory([
      flow('checkout', 'cart', ['done'], [edge('cart', 'pay', 'done', ['purchase'])]),
    ]);

    expect(() => run({ event: '', before: valid, after: valid })).toThrow();
    expect(() =>
      run({
        event: 'purchase',
        before: inventory([
          flow(
            'checkout',
            'cart',
            ['done'],
            [edge('cart', 'pay', 'done', ['purchase']), edge('cart', 'pay', 'done', [])],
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
            Array.from({ length: 5_001 }, (_, i) => edge(`s${i}`, 'step', `s${i + 1}`, [])),
          ),
        ]),
        after: valid,
      }),
    ).toThrow(/oversized/);
  });
});
