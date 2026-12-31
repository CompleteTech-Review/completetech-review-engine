import { describe, expect, it } from 'vitest';
import {
  findConditionalLockOrderInversions,
  type LockAcquisitionPath,
} from '../src/lock-order-conditional-paths.js';

const path = (
  contextId: string,
  locks: string[],
  conditions: Array<{ conditionId: string; value: boolean }> = [],
  guardsComplete = true,
): LockAcquisitionPath => ({
  contextId,
  mayRunConcurrentlyWith: ['a', 'b', 'c'].filter((other) => other !== contextId),
  acquisitions: locks.map((lock, index) => ({
    lock,
    location: { path: `${contextId}.ts`, line: index + 1 },
  })),
  conditions,
  guardsComplete,
});

const analyze = (...paths: LockAcquisitionPath[]) =>
  findConditionalLockOrderInversions({ complete: true, paths });

describe('conditional lock order paths', () => {
  it('reports mutually exclusive branches as infeasible', () => {
    const result = analyze(
      path('a', ['x', 'y'], [{ conditionId: 'flag', value: true }]),
      path('b', ['y', 'x'], [{ conditionId: 'flag', value: false }]),
    );
    expect(result.findings).toEqual([]);
    expect(result.unresolved).toEqual([]);
  });

  it('treats equal condition names with distinct identities independently', () => {
    const result = analyze(
      path('a', ['x', 'y'], [{ conditionId: 'scope-a:flag', value: true }]),
      path('b', ['y', 'x'], [{ conditionId: 'scope-b:flag', value: false }]),
    );
    expect(result.findings[0]?.witnesses).toHaveLength(1);
  });

  it('combines unconditional paths with compatible conditional paths', () => {
    const result = analyze(
      path('a', ['x', 'y']),
      path('b', ['y', 'x'], [{ conditionId: 'f', value: true }]),
    );
    expect(result.findings).toHaveLength(1);
  });

  it('rejects conflicting assignments and retains multiple candidate witnesses', () => {
    const result = analyze(
      path('a', ['x', 'y'], [{ conditionId: 'f', value: true }]),
      path('b', ['y', 'x'], [{ conditionId: 'f', value: false }]),
      path('c', ['y', 'x']),
    );
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.witnesses).toHaveLength(2);
  });

  it('keeps missing guard information unresolved and preserves both locations', () => {
    const result = analyze(path('a', ['x', 'y'], [], false), path('b', ['y', 'x']));
    expect(result.findings).toEqual([]);
    expect(result.unresolved[0]).toMatchObject({
      firstLocation: { path: 'a.ts', line: 1 },
      secondLocation: { path: 'b.ts', line: 1 },
      reason: 'incomplete-guard-information',
    });
  });

  it('requires distinct mutually concurrent contexts', () => {
    const sameContext = path('a', ['y', 'x']);
    expect(analyze(path('a', ['x', 'y']), sameContext).findings).toEqual([]);
    const oneWay = { ...path('b', ['y', 'x']), mayRunConcurrentlyWith: [] };
    expect(analyze(path('a', ['x', 'y']), oneWay).findings).toEqual([]);
  });
});
