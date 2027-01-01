import { describe, expect, it } from 'vitest';
import { analyzeLockScopeExitBalance, type LockScopePath } from '../src/lock-scope-exit-balance.js';

const at = (line: number) => ({ file: 'worker.ts', line, column: 1 });
const acquire = (
  lockId: string,
  line: number,
  scopeId = 'scope',
  depth = 1,
  success: 'acquired' | 'failed' = 'acquired',
) => ({
  kind: 'acquire' as const,
  lockId,
  scopeId,
  depth,
  success,
  location: at(line),
});
const release = (lockId: string, line: number, scopeId = 'scope', depth = 1) => ({
  kind: 'release' as const,
  lockId,
  scopeId,
  depth,
  location: at(line),
});
const path = (
  pathId: string,
  events: LockScopePath['events'],
  entryOwnership: 'known' | 'unknown' = 'known',
): LockScopePath => ({
  pathId,
  complete: true,
  entryOwnership,
  events,
});

describe('offline lock scope exit balance', () => {
  it('accepts balanced ownership, successful reacquisition, and declared recursive depths', () => {
    const result = analyzeLockScopeExitBalance({
      paths: [
        path('reacquire', [acquire('L', 1), release('L', 2), acquire('L', 3), release('L', 4)]),
        path('recursive', [
          acquire('R', 5, 'inner', 1),
          acquire('R', 6, 'inner', 2),
          release('R', 7, 'inner', 2),
          release('R', 8, 'inner', 1),
        ]),
      ],
    });
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('reports a failed try-lock cleanup release and a second release after balance differently', () => {
    const result = analyzeLockScopeExitBalance({
      paths: [
        path('failed-try', [acquire('L', 1, 's', 1, 'failed'), release('L', 2)]),
        path('double-release', [acquire('L', 3), release('L', 4), release('L', 5)]),
        path('never-acquired', [release('M', 6)]),
      ],
    });
    expect(
      result.findings.map(({ pathId, reason, releaseLocation }) => [
        pathId,
        reason,
        releaseLocation.line,
      ]),
    ).toEqual([
      ['double-release', 'already-balanced', 5],
      ['failed-try', 'never-acquired', 2],
      ['never-acquired', 'never-acquired', 6],
    ]);
  });

  it('keeps lock identities and branch paths independent, including a shared cleanup site', () => {
    const result = analyzeLockScopeExitBalance({
      paths: [
        path('a-owns-L', [acquire('L', 1), acquire('M', 2, 'other'), release('L', 9)]),
        path('b-failed-L', [acquire('L', 3, 'scope', 1, 'failed'), release('L', 9)]),
      ],
    });
    expect(
      result.findings.map(({ pathId, releaseLocation }) => [pathId, releaseLocation.line]),
    ).toEqual([['b-failed-L', 9]]);
  });

  it('does not infer entry ownership and marks an ambiguous release inconclusive', () => {
    const result = analyzeLockScopeExitBalance({
      paths: [path('unknown-entry', [release('L', 8)], 'unknown')],
    });
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([
      expect.objectContaining({
        pathId: 'unknown-entry',
        reason: 'unknown-entry-ownership',
        location: at(8),
      }),
    ]);
  });

  it('returns only the first unsupported release on each complete path and ignores incomplete paths', () => {
    const result = analyzeLockScopeExitBalance({
      paths: [
        path('bad', [release('L', 1), release('M', 2)]),
        { ...path('partial', [release('P', 3)]), complete: false },
      ],
    });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({ pathId: 'bad', releaseLocation: at(1) });
    expect(result.inconclusive).toEqual([
      expect.objectContaining({ pathId: 'partial', reason: 'incomplete-path' }),
    ]);
  });

  it('rejects malformed or over-limit decoded input', () => {
    expect(() =>
      analyzeLockScopeExitBalance({ paths: [{ ...path('bad', []), pathId: '' }] }),
    ).toThrow('invalid normalized input');
    expect(() =>
      analyzeLockScopeExitBalance({
        paths: Array.from({ length: 1001 }, (_, index) => path(String(index), [])),
      }),
    ).toThrow('invalid normalized input');
  });
});
