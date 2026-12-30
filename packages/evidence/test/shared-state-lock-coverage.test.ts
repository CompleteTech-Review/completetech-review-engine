import { describe, expect, it } from 'vitest';
import {
  compareSharedStateLockCoverage,
  type SharedStateAccessSite,
} from '../src/shared-state-lock-coverage.js';

const location = (file: string, line: number) => ({ file, line, column: 1 });
const access = (
  siteId: string,
  stateId: string,
  contextId: string,
  locks: string[],
  mode: 'read' | 'write' = 'write',
): SharedStateAccessSite => ({
  siteId,
  stateId,
  contextId,
  mayRunConcurrentlyWith: [contextId === 'worker' ? 'reader' : 'worker'],
  mode,
  heldLocks: locks,
  lockSetComplete: true,
  operation: 'ordinary' as const,
  location: location(`${siteId}.ts`, 1),
});
const pair = (before: SharedStateAccessSite[], after: SharedStateAccessSite[]) =>
  compareSharedStateLockCoverage({
    before: { complete: true, accesses: before },
    after: { complete: true, accesses: after },
  });

describe('offline shared-state lock coverage', () => {
  it('ignores read-only pairs', () => {
    expect(
      pair(
        [
          access('a', 'state', 'reader', ['L'], 'read'),
          access('b', 'state', 'worker', ['L'], 'read'),
        ],
        [access('a', 'state', 'reader', [], 'read'), access('b', 'state', 'worker', [], 'read')],
      ).findings,
    ).toEqual([]);
  });

  it('reports newly unprotected write pairs and preserves both locations', () => {
    const result = pair(
      [access('a', 'state', 'reader', ['L']), access('b', 'state', 'worker', ['L'])],
      [access('a', 'state', 'reader', []), access('b', 'state', 'worker', [])],
    );
    expect(result.findings).toEqual([
      expect.objectContaining({
        stateId: 'state',
        siteIds: ['a', 'b'],
        locations: [location('a.ts', 1), location('b.ts', 1)],
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('does not report a shared lock or a pair with disjoint locks', () => {
    expect(
      pair(
        [access('a', 'state', 'reader', ['L']), access('b', 'state', 'worker', ['L'])],
        [access('a', 'state', 'reader', ['L']), access('b', 'state', 'worker', ['L'])],
      ).findings,
    ).toEqual([]);
    expect(
      pair(
        [access('a', 'state', 'reader', ['A']), access('b', 'state', 'worker', ['B'])],
        [access('a', 'state', 'reader', ['A']), access('b', 'state', 'worker', ['B'])],
      ).findings,
    ).toEqual([]);
    expect(
      pair(
        [access('a', 'state', 'reader', ['L']), access('b', 'state', 'worker', ['L'])],
        [access('a', 'state', 'reader', ['A']), access('b', 'state', 'worker', ['B'])],
      ).findings,
    ).toHaveLength(1);
  });

  it('does not report an unchanged unprotected pair', () => {
    expect(
      pair(
        [access('a', 'state', 'reader', []), access('b', 'state', 'worker', [])],
        [access('a', 'state', 'reader', []), access('b', 'state', 'worker', [])],
      ).findings,
    ).toEqual([]);
  });

  it('uses stable state identities instead of variable names', () => {
    expect(
      pair(
        [access('a', 'state-one', 'reader', ['L']), access('b', 'state-two', 'worker', ['L'])],
        [access('a', 'state-one', 'reader', []), access('b', 'state-two', 'worker', [])],
      ).findings,
    ).toEqual([]);
  });

  it('keeps unknown lock coverage, incomplete snapshots, and unsupported atomics inconclusive', () => {
    const unknown = [
      access('a', 'state', 'reader', []),
      { ...access('b', 'state', 'worker', []), lockSetComplete: false },
    ];
    const unknownResult = pair(
      [access('a', 'state', 'reader', ['L']), access('b', 'state', 'worker', ['L'])],
      unknown,
    );
    expect(unknownResult.findings).toEqual([]);
    expect(unknownResult.inconclusive[0]?.reason).toBe('unknown-lock-coverage');
    const incompleteResult = compareSharedStateLockCoverage({
      before: { complete: false, accesses: [] },
      after: { complete: true, accesses: unknown },
    });
    expect(incompleteResult.findings).toEqual([]);
    expect(incompleteResult.inconclusive).toEqual([{ reason: 'incomplete-snapshot' }]);
    const atomic = [
      access('a', 'state', 'reader', []),
      { ...access('b', 'state', 'worker', []), operation: 'unsupported-atomic' as const },
    ];
    const atomicResult = pair(
      [access('a', 'state', 'reader', ['L']), access('b', 'state', 'worker', ['L'])],
      atomic,
    );
    expect(atomicResult.findings).toEqual([]);
    expect(atomicResult.inconclusive[0]?.reason).toBe('unsupported-atomic-operation');
  });

  it('requires explicit mutual concurrency observations', () => {
    const before = [access('a', 'state', 'reader', ['L']), access('b', 'state', 'worker', ['L'])];
    const after = before.map((site) => ({ ...site, heldLocks: [] }));
    after[0] = { ...after[0]!, mayRunConcurrentlyWith: [] };
    expect(pair(before, after).findings).toEqual([]);
  });
});
