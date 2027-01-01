import { describe, expect, it } from 'vitest';
import {
  compareJourneyEventDoubleCountPaths,
  JOURNEY_EVENT_DOUBLE_COUNT_PATHS_VERSION,
  type JourneyEventDoubleCountFlow,
  type JourneyEventDoubleCountInventory,
  type JourneyEventDoubleCountPathsInput,
  type JourneyEventDoubleCountTransition,
} from '../src/journey-event-double-count-paths.js';

const edge = (
  stateId: string,
  actionId: string,
  nextStateId: string,
  emittedEvents?: readonly string[],
): JourneyEventDoubleCountTransition => ({
  stateId,
  actionId,
  nextStateId,
  ...(emittedEvents !== undefined ? { emittedEvents } : {}),
});

const flow = (
  flowId: string,
  startStateId: string,
  successTerminals: readonly string[],
  oncePerJourneyEvents: readonly string[],
  transitions: readonly JourneyEventDoubleCountTransition[],
  complete = true,
): JourneyEventDoubleCountFlow => ({
  flowId,
  complete,
  startStateId,
  successTerminals,
  oncePerJourneyEvents,
  transitions,
});

const inventory = (
  flows: readonly JourneyEventDoubleCountFlow[],
  complete = true,
): JourneyEventDoubleCountInventory => ({
  complete,
  flows,
});

const run = (input: JourneyEventDoubleCountPathsInput) =>
  compareJourneyEventDoubleCountPaths(input);

describe('journey event double-count paths', () => {
  it('does not flag mutually exclusive branches that each emit the event once', () => {
    const before = inventory([
      flow(
        'checkout',
        'cart',
        ['confirmed'],
        ['order_completed'],
        [
          edge('cart', 'choose_card', 'card', []),
          edge('cart', 'choose_wallet', 'wallet', []),
          edge('card', 'submit', 'confirmed', ['order_completed']),
          edge('wallet', 'submit', 'confirmed', []),
        ],
      ),
    ]);
    const after = inventory([
      flow(
        'checkout',
        'cart',
        ['confirmed'],
        ['order_completed'],
        [
          edge('cart', 'choose_card', 'card', []),
          edge('cart', 'choose_wallet', 'wallet', []),
          edge('card', 'submit', 'confirmed', ['order_completed']),
          edge('wallet', 'submit', 'confirmed', ['order_completed']),
        ],
      ),
    ]);

    expect(run({ before, after })).toEqual({
      validatorVersion: JOURNEY_EVENT_DOUBLE_COUNT_PATHS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('detects a newly introduced retry loop that can emit a once-per-journey event twice', () => {
    const before = inventory([
      flow(
        'checkout',
        'review',
        ['confirmed'],
        ['order_submitted'],
        [
          edge('review', 'submit', 'processing', ['order_submitted']),
          edge('processing', 'ok', 'confirmed', []),
          edge('processing', 'fail', 'error', []),
          edge('error', 'retry', 'processing', []),
        ],
      ),
    ]);
    const after = inventory([
      flow(
        'checkout',
        'review',
        ['confirmed'],
        ['order_submitted'],
        [
          edge('review', 'submit', 'processing', ['order_submitted']),
          edge('processing', 'ok', 'confirmed', []),
          edge('processing', 'fail', 'error', []),
          edge('error', 'retry', 'review', []),
        ],
      ),
    ]);

    expect(run({ before, after })).toEqual({
      validatorVersion: JOURNEY_EVENT_DOUBLE_COUNT_PATHS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'event-double-counted',
          flowId: 'checkout',
          event: 'order_submitted',
          terminalStateId: 'confirmed',
          path: [
            { stateId: 'review', actionId: 'submit', nextStateId: 'processing' },
            { stateId: 'processing', actionId: 'fail', nextStateId: 'error' },
            { stateId: 'error', actionId: 'retry', nextStateId: 'review' },
            { stateId: 'review', actionId: 'submit', nextStateId: 'processing' },
            { stateId: 'processing', actionId: 'ok', nextStateId: 'confirmed' },
          ],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('ignores double emissions on an abandoned path that never reaches a success terminal', () => {
    const before = inventory([
      flow(
        'signup',
        'start',
        ['activated'],
        ['signup_submitted'],
        [
          edge('start', 'submit', 'verify', ['signup_submitted']),
          edge('verify', 'confirm', 'activated', []),
        ],
      ),
    ]);
    const after = inventory([
      flow(
        'signup',
        'start',
        ['activated'],
        ['signup_submitted'],
        [
          edge('start', 'submit', 'verify', ['signup_submitted']),
          edge('verify', 'confirm', 'activated', []),
          edge('verify', 'abandon', 'dropped', ['signup_submitted']),
        ],
      ),
    ]);

    expect(run({ before, after })).toEqual({
      validatorVersion: JOURNEY_EVENT_DOUBLE_COUNT_PATHS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('detects a double emission introduced along a merged branch', () => {
    const before = inventory([
      flow(
        'checkout',
        'cart',
        ['done'],
        ['purchase'],
        [
          edge('cart', 'choose_card', 'card', []),
          edge('cart', 'choose_wallet', 'wallet', []),
          edge('card', 'continue', 'receipt', []),
          edge('wallet', 'continue', 'receipt', []),
          edge('receipt', 'finish', 'done', ['purchase']),
        ],
      ),
    ]);
    const after = inventory([
      flow(
        'checkout',
        'cart',
        ['done'],
        ['purchase'],
        [
          edge('cart', 'choose_wallet', 'wallet', []),
          edge('cart', 'choose_card', 'card', []),
          edge('card', 'continue', 'receipt', ['purchase']),
          edge('wallet', 'continue', 'receipt', []),
          edge('receipt', 'finish', 'done', ['purchase']),
        ],
      ),
    ]);

    expect(run({ before, after })).toEqual({
      validatorVersion: JOURNEY_EVENT_DOUBLE_COUNT_PATHS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'event-double-counted',
          flowId: 'checkout',
          event: 'purchase',
          terminalStateId: 'done',
          path: [
            { stateId: 'cart', actionId: 'choose_card', nextStateId: 'card' },
            { stateId: 'card', actionId: 'continue', nextStateId: 'receipt' },
            { stateId: 'receipt', actionId: 'finish', nextStateId: 'done' },
          ],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('suppresses repeats that already existed in base', () => {
    const doubled = inventory([
      flow(
        'checkout',
        'cart',
        ['done'],
        ['purchase'],
        [
          edge('cart', 'confirm', 'review', ['purchase']),
          edge('review', 'pay', 'done', ['purchase']),
        ],
      ),
    ]);

    expect(run({ before: doubled, after: doubled })).toEqual({
      validatorVersion: JOURNEY_EVENT_DOUBLE_COUNT_PATHS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('produces deterministic paths regardless of input transition order and isolates flows', () => {
    const before = inventory([
      flow(
        'checkout',
        'start',
        ['done'],
        ['order_placed'],
        [edge('start', 'step', 'mid', []), edge('mid', 'finish', 'done', ['order_placed'])],
      ),
      flow(
        'subscription',
        'start',
        ['done'],
        [],
        [
          edge('start', 'step', 'mid', ['order_placed']),
          edge('mid', 'finish', 'done', ['order_placed']),
        ],
      ),
    ]);
    const afterA = inventory([
      flow(
        'subscription',
        'start',
        ['done'],
        [],
        [
          edge('start', 'step', 'mid', ['order_placed']),
          edge('mid', 'finish', 'done', ['order_placed']),
        ],
      ),
      flow(
        'checkout',
        'start',
        ['done'],
        ['order_placed'],
        [
          edge('start', 'route_b', 'mid', ['order_placed']),
          edge('start', 'route_a', 'mid', ['order_placed']),
          edge('mid', 'finish', 'done', ['order_placed']),
        ],
      ),
    ]);
    const afterB = inventory([
      flow(
        'checkout',
        'start',
        ['done'],
        ['order_placed'],
        [
          edge('start', 'route_a', 'mid', ['order_placed']),
          edge('mid', 'finish', 'done', ['order_placed']),
          edge('start', 'route_b', 'mid', ['order_placed']),
        ],
      ),
      flow(
        'subscription',
        'start',
        ['done'],
        [],
        [
          edge('start', 'step', 'mid', ['order_placed']),
          edge('mid', 'finish', 'done', ['order_placed']),
        ],
      ),
    ]);

    const resultA = run({ before, after: afterA });
    const resultB = run({ before, after: afterB });
    expect(resultA).toEqual(resultB);
    expect(resultA.diagnostics).toEqual([
      {
        code: 'event-double-counted',
        flowId: 'checkout',
        event: 'order_placed',
        terminalStateId: 'done',
        path: [
          { stateId: 'start', actionId: 'route_a', nextStateId: 'mid' },
          { stateId: 'mid', actionId: 'finish', nextStateId: 'done' },
        ],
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
        ['purchase'],
        [edge('cart', 'prepare', 'review', []), edge('review', 'pay', 'done', ['purchase'])],
      ),
    ]);
    const knownEmptyAfter = inventory([
      flow(
        'checkout',
        'cart',
        ['done'],
        ['purchase'],
        [
          edge('cart', 'prepare', 'review', ['purchase']),
          edge('review', 'pay', 'done', ['purchase']),
        ],
      ),
    ]);
    const missing = inventory([
      flow(
        'checkout',
        'cart',
        ['done'],
        ['purchase'],
        [edge('cart', 'prepare', 'review'), edge('review', 'pay', 'done', ['purchase'])],
      ),
    ]);

    const emptyResult = run({ before: knownEmpty, after: knownEmptyAfter });
    expect(emptyResult.status).toBe('complete');
    expect(emptyResult.diagnostics).toHaveLength(1);
    expect(emptyResult.diagnostics[0]).toMatchObject({ code: 'event-double-counted' });

    const missingResult = run({ before: knownEmpty, after: missing });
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
      ['purchase'],
      [edge('cart', 'pay', 'done', ['purchase'])],
    );

    expect(
      run({
        before: inventory([completeFlow], false),
        after: inventory([completeFlow]),
      }),
    ).toEqual({
      validatorVersion: JOURNEY_EVENT_DOUBLE_COUNT_PATHS_VERSION,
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
        before: inventory([completeFlow]),
        after: inventory([
          flow('checkout', 'cart', ['done'], ['purchase'], completeFlow.transitions, false),
        ]),
      }),
    ).toEqual({
      validatorVersion: JOURNEY_EVENT_DOUBLE_COUNT_PATHS_VERSION,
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

  it('rejects duplicate edge identity, malformed inputs, and oversized graphs', () => {
    const valid = inventory([
      flow('checkout', 'cart', ['done'], ['purchase'], [edge('cart', 'pay', 'done', ['purchase'])]),
    ]);

    expect(() =>
      run({
        before: inventory([
          flow(
            'checkout',
            'cart',
            ['done'],
            ['purchase'],
            [edge('cart', 'pay', 'done', ['purchase']), edge('cart', 'pay', 'done', [])],
          ),
        ]),
        after: valid,
      }),
    ).toThrow(/duplicate/);

    expect(() =>
      run({
        before: inventory([
          flow('checkout', 'cart', ['done'], [''], [edge('cart', 'pay', 'done', [])]),
        ]),
        after: valid,
      }),
    ).toThrow();

    expect(() =>
      run({
        before: inventory([
          flow(
            'checkout',
            'cart',
            ['done'],
            ['purchase', 'purchase'],
            [edge('cart', 'pay', 'done', [])],
          ),
        ]),
        after: valid,
      }),
    ).toThrow(/duplicate/);

    expect(() =>
      run({
        before: inventory([
          flow(
            'checkout',
            's0',
            ['done'],
            ['purchase'],
            Array.from({ length: 5_001 }, (_, i) => edge(`s${i}`, 'step', `s${i + 1}`, [])),
          ),
        ]),
        after: valid,
      }),
    ).toThrow(/oversized/);
  });
});
