import { describe, expect, it } from 'vitest';
import { analyzeRetryDeadlinePropagation } from '../src/retry-deadline-propagation.js';

const attempt = (patch: Record<string, unknown> = {}) => ({
  callPathId: 'request-child',
  parentScopeId: 'request-1',
  attempt: 1,
  parentDeadlineOrigin: 'request-start',
  parentDeadlineMs: 100,
  elapsedFromParentMs: 20,
  childDeadlineOrigin: 'request-start',
  childLimitMs: 80,
  enforcedChildCapMs: undefined,
  ...patch,
});
const run = (attempts: Record<string, unknown>[]) =>
  analyzeRetryDeadlinePropagation({ attempts } as unknown as Parameters<
    typeof analyzeRetryDeadlinePropagation
  >[0]);

describe('retry deadline propagation', () => {
  it('reports the first late retry whose reset timeout extends past the parent and quantifies overrun', () => {
    const result = run([
      attempt(),
      attempt({
        attempt: 2,
        elapsedFromParentMs: 75,
        childDeadlineOrigin: 'child-retry-2',
        childLimitMs: 40,
      }),
      attempt({
        attempt: 3,
        elapsedFromParentMs: 90,
        childDeadlineOrigin: 'child-retry-3',
        childLimitMs: 40,
      }),
    ]);
    expect(result.findings).toMatchObject([
      { status: 'configuration-risk', attempt: 2, overrunMs: 15, parentScopeId: 'request-1' },
    ]);
  });

  it('treats exact boundary equality as fitting and a reset that still fits as no risk', () => {
    expect(
      run([attempt({ elapsedFromParentMs: 70, childDeadlineOrigin: 'fresh', childLimitMs: 30 })])
        .findings,
    ).toEqual([]);
    expect(
      run([attempt({ elapsedFromParentMs: 69, childDeadlineOrigin: 'fresh', childLimitMs: 30 })])
        .findings,
    ).toEqual([]);
  });

  it('honors a shorter enforced child cap', () => {
    expect(
      run([
        attempt({
          elapsedFromParentMs: 75,
          childDeadlineOrigin: 'fresh',
          childLimitMs: 40,
          enforcedChildCapMs: 20,
        }),
      ]).findings,
    ).toEqual([]);
  });

  it('keeps missing propagation evidence unknown and does not mix parent scopes', () => {
    expect(run([attempt({ childDeadlineOrigin: undefined })]).findings).toMatchObject([
      { status: 'unknown', reason: 'missing-evidence' },
    ]);
    expect(
      run([
        attempt({
          parentScopeId: 'scope-a',
          elapsedFromParentMs: 90,
          childDeadlineOrigin: 'fresh',
          childLimitMs: 20,
        }),
        attempt({
          parentScopeId: 'scope-b',
          attempt: 2,
          elapsedFromParentMs: 90,
          childDeadlineOrigin: 'fresh',
          childLimitMs: 20,
        }),
      ]).findings.map(({ parentScopeId, attempt: index }) => [parentScopeId, index]),
    ).toEqual([
      ['scope-a', 1],
      ['scope-b', 2],
    ]);
  });

  it('does not call a static risk an observed timeout', () => {
    expect(
      run([attempt({ elapsedFromParentMs: 90, childDeadlineOrigin: 'fresh', childLimitMs: 20 })])
        .findings[0],
    ).toMatchObject({ status: 'configuration-risk', observedTimeout: false });
  });

  it('returns unknown when deadline arithmetic overflows', () => {
    expect(
      run([
        attempt({
          parentDeadlineMs: Number.MAX_SAFE_INTEGER,
          elapsedFromParentMs: Number.MAX_SAFE_INTEGER - 1,
          childDeadlineOrigin: 'fresh',
          childLimitMs: 10,
        }),
      ]).findings,
    ).toMatchObject([{ status: 'unknown', reason: 'unsafe-arithmetic' }]);
  });
});
