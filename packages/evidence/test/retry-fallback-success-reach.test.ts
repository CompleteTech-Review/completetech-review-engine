import { describe, expect, it } from 'vitest';
import {
  RETRY_FALLBACK_SUCCESS_REACH_VERSION,
  compareRetryFallbackSuccessReach,
  evaluateRetryFallbackSuccessReachSide,
  type RetryFallbackSuccessEdge,
  type RetryFallbackSuccessReachSide,
} from '../src/retry-fallback-success-reach.js';

function edge(from: string, to: string, attemptCost?: number | null): RetryFallbackSuccessEdge {
  if (attemptCost === undefined) {
    return { from, to };
  }
  return { from, to, attemptCost };
}

function side(
  overrides: Partial<RetryFallbackSuccessReachSide> = {},
): RetryFallbackSuccessReachSide {
  return {
    attemptAllowance: 10,
    entryPoints: ['entry'],
    successDestinations: ['ok'],
    edges: [edge('entry', 'ok', 4)],
    ...overrides,
  };
}

describe('retry fallback success reach', () => {
  it('detects when a reduced shared attempt allowance makes a success route unaffordable', () => {
    const graph = [edge('entry', 'retry-1', 3), edge('retry-1', 'ok', 4)];
    const result = compareRetryFallbackSuccessReach({
      before: side({ attemptAllowance: 8, edges: graph }),
      after: side({ attemptAllowance: 6, edges: graph }),
    });

    expect(result.validatorVersion).toBe(RETRY_FALLBACK_SUCCESS_REACH_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.before.destinations).toEqual([
      {
        destination: 'ok',
        status: 'affordable',
        minCost: 7,
        attemptAllowance: 8,
        headroom: 1,
        entryPoint: 'entry',
        witness: ['entry', 'retry-1', 'ok'],
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.after.destinations).toEqual([
      {
        destination: 'ok',
        status: 'unaffordable',
        minCost: 7,
        attemptAllowance: 6,
        shortfall: 1,
        entryPoint: 'entry',
        witness: ['entry', 'retry-1', 'ok'],
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.diagnostics).toEqual([
      {
        code: 'success-route-became-unaffordable',
        destination: 'ok',
        beforeAllowance: 8,
        afterAllowance: 6,
        beforeMinCost: 7,
        afterMinCost: 7,
        shortfall: 1,
        beforeWitness: ['entry', 'retry-1', 'ok'],
        afterWitness: ['entry', 'retry-1', 'ok'],
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_FALLBACK_SUCCESS_REACH_VERSION,
      },
    ]);
  });

  it('uses an alternative cheaper branch when a direct route exceeds the allowance', () => {
    const edges = [
      edge('entry', 'expensive', 5),
      edge('expensive', 'ok', 5),
      edge('entry', 'cheap-a', 2),
      edge('cheap-a', 'cheap-b', 2),
      edge('cheap-b', 'ok', 1),
    ];
    const result = compareRetryFallbackSuccessReach({
      before: side({ attemptAllowance: 10, edges }),
      after: side({ attemptAllowance: 5, edges }),
    });

    expect(result.after.destinations[0]).toMatchObject({
      destination: 'ok',
      status: 'affordable',
      minCost: 5,
      headroom: 0,
      witness: ['entry', 'cheap-a', 'cheap-b', 'ok'],
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('treats an exact fit as affordable', () => {
    const result = evaluateRetryFallbackSuccessReachSide(
      side({
        attemptAllowance: 6,
        edges: [edge('entry', 'mid', 2), edge('mid', 'ok', 4)],
      }),
    );

    expect(result.destinations[0]).toMatchObject({
      destination: 'ok',
      status: 'affordable',
      minCost: 6,
      attemptAllowance: 6,
      headroom: 0,
      witness: ['entry', 'mid', 'ok'],
    });
  });

  it('handles self-loops and multi-node cycles without looping', () => {
    const edges = [
      edge('entry', 'entry', 1),
      edge('entry', 'a', 2),
      edge('a', 'b', 1),
      edge('b', 'a', 1),
      edge('b', 'ok', 2),
    ];
    const result = evaluateRetryFallbackSuccessReachSide(
      side({
        attemptAllowance: 5,
        edges,
      }),
    );

    expect(result.destinations[0]).toMatchObject({
      destination: 'ok',
      status: 'affordable',
      minCost: 5,
      headroom: 0,
      witness: ['entry', 'a', 'b', 'ok'],
    });
  });

  it('breaks equal-cost ties deterministically regardless of input ordering', () => {
    const edgesA = [
      edge('entry', 'z-branch', 2),
      edge('z-branch', 'ok', 2),
      edge('entry', 'a-branch', 2),
      edge('a-branch', 'ok', 2),
    ];
    const edgesB = [...edgesA].reverse();

    const resultA = evaluateRetryFallbackSuccessReachSide(
      side({
        attemptAllowance: 4,
        entryPoints: ['entry-z', 'entry'],
        successDestinations: ['ok-z', 'ok'],
        edges: [...edgesA, edge('entry-z', 'ok', 4), edge('entry', 'ok-z', 4)],
      }),
    );
    const resultB = evaluateRetryFallbackSuccessReachSide(
      side({
        attemptAllowance: 4,
        entryPoints: ['entry', 'entry-z'],
        successDestinations: ['ok', 'ok-z'],
        edges: [...edgesB, edge('entry', 'ok-z', 4), edge('entry-z', 'ok', 4)].reverse(),
      }),
    );

    expect(resultA).toEqual(resultB);
    expect(resultA.destinations).toEqual([
      {
        destination: 'ok',
        status: 'affordable',
        minCost: 4,
        attemptAllowance: 4,
        headroom: 0,
        entryPoint: 'entry',
        witness: ['entry', 'a-branch', 'ok'],
        evidenceLevel: 'static_tool',
      },
      {
        destination: 'ok-z',
        status: 'affordable',
        minCost: 4,
        attemptAllowance: 4,
        headroom: 0,
        entryPoint: 'entry',
        witness: ['entry', 'ok-z'],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('handles a shared suffix across multiple entry points and destinations', () => {
    const edges = [
      edge('entry-a', 'shared', 5),
      edge('entry-b', 'shared', 2),
      edge('shared', 'suffix', 2),
      edge('suffix', 'goal-1', 1),
      edge('suffix', 'goal-2', 4),
    ];
    const result = compareRetryFallbackSuccessReach({
      before: side({
        attemptAllowance: 8,
        entryPoints: ['entry-a', 'entry-b'],
        successDestinations: ['goal-1', 'goal-2'],
        edges,
      }),
      after: side({
        attemptAllowance: 5,
        entryPoints: ['entry-a', 'entry-b'],
        successDestinations: ['goal-1', 'goal-2'],
        edges,
      }),
    });

    expect(result.after.destinations).toEqual([
      {
        destination: 'goal-1',
        status: 'affordable',
        minCost: 5,
        attemptAllowance: 5,
        headroom: 0,
        entryPoint: 'entry-b',
        witness: ['entry-b', 'shared', 'suffix', 'goal-1'],
        evidenceLevel: 'static_tool',
      },
      {
        destination: 'goal-2',
        status: 'unaffordable',
        minCost: 8,
        attemptAllowance: 5,
        shortfall: 3,
        entryPoint: 'entry-b',
        witness: ['entry-b', 'shared', 'suffix', 'goal-2'],
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.diagnostics).toEqual([
      {
        code: 'success-route-became-unaffordable',
        destination: 'goal-2',
        beforeAllowance: 8,
        afterAllowance: 5,
        beforeMinCost: 8,
        afterMinCost: 8,
        shortfall: 3,
        beforeWitness: ['entry-b', 'shared', 'suffix', 'goal-2'],
        afterWitness: ['entry-b', 'shared', 'suffix', 'goal-2'],
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_FALLBACK_SUCCESS_REACH_VERSION,
      },
    ]);
  });

  it('distinguishes an absent path from a reachable but unaffordable route', () => {
    const result = compareRetryFallbackSuccessReach({
      before: side({
        attemptAllowance: 10,
        successDestinations: ['removed', 'too-expensive'],
        edges: [edge('entry', 'removed', 2), edge('entry', 'too-expensive', 6)],
      }),
      after: side({
        attemptAllowance: 4,
        successDestinations: ['removed', 'too-expensive'],
        edges: [edge('entry', 'too-expensive', 6)],
      }),
    });

    expect(result.after.destinations).toEqual([
      {
        destination: 'removed',
        status: 'no-path',
        minCost: null,
        attemptAllowance: 4,
        entryPoint: null,
        witness: null,
        evidenceLevel: 'static_tool',
      },
      {
        destination: 'too-expensive',
        status: 'unaffordable',
        minCost: 6,
        attemptAllowance: 4,
        shortfall: 2,
        entryPoint: 'entry',
        witness: ['entry', 'too-expensive'],
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.diagnostics).toEqual([
      {
        code: 'success-route-became-no-path',
        destination: 'removed',
        beforeStatus: 'affordable',
        beforeMinCost: 2,
        beforeWitness: ['entry', 'removed'],
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_FALLBACK_SUCCESS_REACH_VERSION,
      },
      {
        code: 'success-route-became-unaffordable',
        destination: 'too-expensive',
        beforeAllowance: 10,
        afterAllowance: 4,
        beforeMinCost: 6,
        afterMinCost: 6,
        shortfall: 2,
        beforeWitness: ['entry', 'too-expensive'],
        afterWitness: ['entry', 'too-expensive'],
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_FALLBACK_SUCCESS_REACH_VERSION,
      },
    ]);
  });

  it('allows zero-cost trivial reach when an entry point is also a success destination', () => {
    const result = evaluateRetryFallbackSuccessReachSide(
      side({
        attemptAllowance: 0,
        entryPoints: ['ok'],
        successDestinations: ['ok'],
        edges: [],
      }),
    );

    expect(result.destinations).toEqual([
      {
        destination: 'ok',
        status: 'affordable',
        minCost: 0,
        attemptAllowance: 0,
        headroom: 0,
        entryPoint: 'ok',
        witness: ['ok'],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports inconclusive missing-weight when a relevant edge lacks a weight', () => {
    const result = compareRetryFallbackSuccessReach({
      before: side({
        attemptAllowance: 10,
        successDestinations: ['known', 'uncertain'],
        edges: [edge('entry', 'known', 3), edge('entry', 'uncertain', 3)],
      }),
      after: side({
        attemptAllowance: 10,
        successDestinations: ['known', 'uncertain'],
        edges: [
          edge('entry', 'known', 3),
          edge('entry', 'mid', 2),
          edge('mid', 'uncertain', undefined),
          edge('isolated-a', 'isolated-b', null),
        ],
      }),
    });

    expect(result.after.destinations).toEqual([
      {
        destination: 'known',
        status: 'affordable',
        minCost: 3,
        attemptAllowance: 10,
        headroom: 7,
        entryPoint: 'entry',
        witness: ['entry', 'known'],
        evidenceLevel: 'static_tool',
      },
      {
        destination: 'uncertain',
        status: 'inconclusive',
        reason: 'missing-weight',
        missingEdge: { from: 'mid', to: 'uncertain' },
        minCost: null,
        attemptAllowance: 10,
        entryPoint: null,
        witness: null,
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.diagnostics).toEqual([
      {
        code: 'inconclusive',
        destination: 'uncertain',
        reason: 'missing-weight',
        missingEdge: { from: 'mid', to: 'uncertain' },
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_FALLBACK_SUCCESS_REACH_VERSION,
      },
    ]);
  });

  it('keeps exact large safe costs and reports unsafe-arithmetic when the minimum cost overflows', () => {
    const max = Number.MAX_SAFE_INTEGER;
    const exactFit = evaluateRetryFallbackSuccessReachSide(
      side({
        attemptAllowance: max,
        edges: [edge('entry', 'mid', max - 1), edge('mid', 'ok', 1)],
      }),
    );
    expect(exactFit.destinations[0]).toMatchObject({
      destination: 'ok',
      status: 'affordable',
      minCost: max,
      headroom: 0,
      witness: ['entry', 'mid', 'ok'],
    });

    const overflow = compareRetryFallbackSuccessReach({
      before: side({
        attemptAllowance: max,
        edges: [edge('entry', 'mid', max), edge('mid', 'ok', 1)],
      }),
      after: side({
        attemptAllowance: max,
        edges: [edge('entry', 'mid', max), edge('mid', 'ok', 1)],
      }),
    });
    expect(overflow.before.destinations[0]).toEqual({
      destination: 'ok',
      status: 'inconclusive',
      reason: 'unsafe-arithmetic',
      minCost: null,
      attemptAllowance: max,
      entryPoint: null,
      witness: null,
      evidenceLevel: 'static_tool',
    });
    expect(overflow.diagnostics).toEqual([
      {
        code: 'inconclusive',
        destination: 'ok',
        reason: 'unsafe-arithmetic',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_FALLBACK_SUCCESS_REACH_VERSION,
      },
    ]);
  });

  it('reports missing-destination when a destination only exists on one side', () => {
    const result = compareRetryFallbackSuccessReach({
      before: side({ successDestinations: ['a'] }),
      after: side({ successDestinations: ['b'] }),
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'inconclusive',
        destination: 'a',
        reason: 'missing-destination',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_FALLBACK_SUCCESS_REACH_VERSION,
      },
      {
        code: 'inconclusive',
        destination: 'b',
        reason: 'missing-destination',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_FALLBACK_SUCCESS_REACH_VERSION,
      },
    ]);
  });

  it('prefers a safe-integer alternative branch over an overflowing branch', () => {
    const max = Number.MAX_SAFE_INTEGER;
    const result = evaluateRetryFallbackSuccessReachSide(
      side({
        attemptAllowance: 10,
        edges: [
          edge('entry', 'big', max),
          edge('big', 'ok', 100),
          edge('entry', 'small', 4),
          edge('small', 'ok', 5),
        ],
      }),
    );

    expect(result.destinations[0]).toMatchObject({
      destination: 'ok',
      status: 'affordable',
      minCost: 9,
      headroom: 1,
      witness: ['entry', 'small', 'ok'],
    });
  });

  it('does not mutate caller inputs', () => {
    const input = {
      before: side({
        entryPoints: ['entry-b', 'entry-a'],
        successDestinations: ['ok-b', 'ok-a'],
        edges: [edge('entry-b', 'ok-b', 2), edge('entry-a', 'ok-a', 3)],
      }),
      after: side({
        attemptAllowance: 2,
        entryPoints: ['entry-b', 'entry-a'],
        successDestinations: ['ok-b', 'ok-a'],
        edges: [edge('entry-b', 'ok-b', 2), edge('entry-a', 'ok-a', 3)],
      }),
    };
    const snapshot = JSON.stringify(input);
    compareRetryFallbackSuccessReach(input);
    expect(JSON.stringify(input)).toBe(snapshot);
  });

  const max = Number.MAX_SAFE_INTEGER;
  it.each([
    { attemptAllowance: -1 },
    { attemptAllowance: 1.5 },
    { attemptAllowance: max + 1 },
    { attemptAllowance: Infinity },
    { entryPoints: ['bad entry'] },
    { entryPoints: ['a', 'a'] },
    { entryPoints: new Array<string>(1) },
    { entryPoints: Array.from({ length: 1001 }, (_, i) => `e${i}`) },
    { successDestinations: [''] },
    { successDestinations: ['ok', 'ok'] },
    { successDestinations: Array.from({ length: 1001 }, (_, i) => `d${i}`) },
    { edges: [edge('entry', 'ok', 0)] },
    { edges: [edge('entry', 'ok', -2)] },
    { edges: [edge('entry', 'ok', 1.5)] },
    { edges: [edge('entry', 'ok', max + 1)] },
    { edges: [edge('entry', 'bad dest', 1)] },
    { edges: [edge('entry', 'ok', 1), edge('entry', 'ok', 2)] },
    { edges: new Array<RetryFallbackSuccessEdge>(1) },
    { edges: Array.from({ length: 1001 }, (_, i) => edge(`n${i}`, `n${i + 1}`, 1)) },
  ])('rejects invalid or ambiguous normalized inputs (case %#)', (override) => {
    expect(() => evaluateRetryFallbackSuccessReachSide(side(override))).toThrow(
      'invalid normalized input',
    );
  });
});
