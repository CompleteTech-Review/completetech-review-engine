import { describe, expect, it } from 'vitest';
import {
  assessRetryFallbackCycleBudget,
  type RetryFallbackCycleBudgetInput,
  type RetryFallbackRoute,
} from '../src/retry-fallback-cycle-budget.js';

function route(
  handlerId: string,
  attemptsPerVisit: number,
  nextHandlerId: string | null,
  errorClass = 'timeout',
): RetryFallbackRoute {
  return { handlerId, errorClass, attemptsPerVisit, nextHandlerId };
}

const input: RetryFallbackCycleBudgetInput = {
  startHandlerId: 'a',
  errorClass: 'timeout',
  maxTransitions: 4,
  attemptBudget: 12,
  routes: [route('a', 2, 'b'), route('b', 3, 'a')],
};

describe('retry fallback cycle budget', () => {
  it('charges every self-loop visit even after exceeding the comparison budget', () => {
    const result = assessRetryFallbackCycleBudget({
      ...input,
      routes: [route('a', 3, 'a')],
      maxTransitions: 1_000_000_000,
    });
    expect(result).toMatchObject({
      status: 'exceeds',
      maxTotalAttempts: 3_000_000_003,
      attemptBudget: 12,
      transitionsUsed: 1_000_000_000,
      reason: 'transition-limit',
      evidenceLevel: 'static_tool',
      validatorVersion: '1.0.0',
    });
    expect(result.witness).toEqual({ path: ['a'], repeatFrom: 0 });
  });

  it('counts a partial last lap of a two-handler cycle and accepts an exact fit', () => {
    expect(assessRetryFallbackCycleBudget(input)).toMatchObject({
      status: 'fits',
      maxTotalAttempts: 12,
      transitionsUsed: 4,
      witness: { path: ['a', 'b'], repeatFrom: 0 },
    });
  });

  it('spends the same allowance on the lead-in and the cycle, in route order', () => {
    const routes = Object.freeze([route('entry', 7, 'b'), ...input.routes]);
    const query = { ...input, routes, startHandlerId: 'entry', maxTransitions: 6 };
    const result = assessRetryFallbackCycleBudget(query);
    expect(result).toMatchObject({
      status: 'exceeds',
      maxTotalAttempts: 22,
      transitionsUsed: 6,
      witness: { path: ['entry', 'b', 'a'], repeatFrom: 1 },
    });
    expect(assessRetryFallbackCycleBudget({ ...query, routes: [...routes].reverse() })).toEqual(
      result,
    );
  });

  it('stops at the explicit exit for the selected error and counts its visit', () => {
    const routes = [
      ...input.routes,
      route('a', 1, 'b', 'Timeout'),
      route('b', 4, null, 'Timeout'),
      route('unreachable', 7, 'missing', 'Timeout'),
    ];
    expect(
      assessRetryFallbackCycleBudget({ ...input, routes, errorClass: 'Timeout' }),
    ).toMatchObject({
      status: 'fits',
      maxTotalAttempts: 5,
      reason: 'terminal',
      transitionsUsed: 1,
      witness: { path: ['a', 'b'], repeatFrom: null },
    });
  });

  it('charges only the starting handler with zero transitions', () => {
    expect(
      assessRetryFallbackCycleBudget({
        ...input,
        maxTransitions: 0,
        attemptBudget: 0,
        routes: [route('a', 2, 'missing')],
      }),
    ).toMatchObject({
      status: 'exceeds',
      maxTotalAttempts: 2,
      transitionsUsed: 0,
      witness: { path: ['a'], repeatFrom: null },
    });
  });

  it('does not use a different error or a partial sum for a missing destination', () => {
    const routes = [route('a', 20, 'b'), route('b', 1, null, 'other')];
    expect(assessRetryFallbackCycleBudget({ ...input, routes })).toMatchObject({
      status: 'unknown',
      reason: 'missing-route',
      missingHandlerId: 'b',
      maxTotalAttempts: null,
      evidenceLevel: 'static_tool',
      witness: { path: ['a'], repeatFrom: null },
    });
  });

  it('reports a missing start even with no transitions', () => {
    expect(
      assessRetryFallbackCycleBudget({ ...input, routes: [], maxTransitions: 0 }),
    ).toMatchObject({
      status: 'unknown',
      missingHandlerId: 'a',
      maxTotalAttempts: null,
      witness: { path: [], repeatFrom: null },
    });
  });

  const max = Number.MAX_SAFE_INTEGER;
  it('keeps an exact safe total at the integer boundary', () => {
    expect(
      assessRetryFallbackCycleBudget({
        ...input,
        maxTransitions: max - 1,
        attemptBudget: max,
        routes: [route('a', 1, 'a')],
      }),
    ).toMatchObject({ status: 'fits', maxTotalAttempts: max });
  });

  it.each([
    [1, [route('a', max, 'b'), route('b', 1, null)]],
    [2, [route('a', Math.floor(max / 3) + 1, 'a')]],
    [max, [route('a', 1, 'a')]],
  ] as const)('returns unknown for overflow with %i transitions', (maxTransitions, routes) => {
    expect(assessRetryFallbackCycleBudget({ ...input, maxTransitions, routes })).toMatchObject({
      status: 'unknown',
      reason: 'unsafe-arithmetic',
      maxTotalAttempts: null,
      evidenceLevel: 'static_tool',
    });
  });

  it.each([
    { maxTransitions: -1 },
    { maxTransitions: 1.5 },
    { maxTransitions: max + 1 },
    { attemptBudget: -1 },
    { attemptBudget: Infinity },
    { errorClass: '' },
    { startHandlerId: 'a'.repeat(129) },
    { routes: [route('a', 0, null)] },
    { routes: [route('a', 1.5, null)] },
    { routes: [route('a', max + 1, null)] },
    { routes: [route('a', 2, 'bad destination')] },
    { routes: [route('a', 1, null), route('a', 2, 'a')] },
    { routes: new Array<RetryFallbackRoute>(1) },
    { routes: Array.from({ length: 1001 }, (_, i) => route(String(i), 1, null)) },
  ])('rejects invalid or ambiguous declarations (case %#)', (override) => {
    expect(() => assessRetryFallbackCycleBudget({ ...input, ...override })).toThrow(
      'invalid normalized input',
    );
  });
});
