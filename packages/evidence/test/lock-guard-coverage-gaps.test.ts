import { describe, expect, it } from 'vitest';
import {
  compareLockGuardCoverageGaps,
  type LockGuardAccessSite,
} from '../src/lock-guard-coverage-gaps.js';

const site = (
  siteId: string,
  operationId: string,
  stateId: string,
  heldLocks: string[],
  line = 1,
  requiredLockId = 'mutex',
): LockGuardAccessSite => ({
  siteId,
  operationId,
  stateId,
  requiredLockId,
  heldLocks,
  lockSetComplete: true,
  location: { file: `${siteId}.ts`, line, column: 1 },
});

const compare = (before: LockGuardAccessSite[], after: LockGuardAccessSite[]) =>
  compareLockGuardCoverageGaps({
    before: { complete: true, accesses: before },
    after: { complete: true, accesses: after },
  });

describe('lock guard coverage gaps', () => {
  it('reports an inserted early return read with its protected witness and current locations', () => {
    const before = [site('update', 'refresh', 'cache', ['mutex'], 8)];
    const after = [
      site('update', 'refresh', 'cache', ['mutex'], 12),
      site('early-read', 'refresh', 'cache', [], 4),
    ];
    expect(compare(before, after).findings).toEqual([
      {
        operationId: 'refresh',
        stateId: 'cache',
        requiredLockId: 'mutex',
        protectedWitness: {
          siteId: 'update',
          location: { file: 'update.ts', line: 12, column: 1 },
        },
        unprotectedSites: [
          {
            siteId: 'early-read',
            location: { file: 'early-read.ts', line: 4, column: 1 },
          },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not combine the same lock across operations or unrelated state', () => {
    expect(
      compare(
        [site('old-a', 'refresh', 'cache', ['mutex']), site('old-b', 'other', 'cache', ['mutex'])],
        [site('new-a', 'refresh', 'cache', []), site('new-b', 'other', 'other-state', [])],
      ).findings,
    ).toEqual([]);
  });

  it('does not report complete coverage or wholesale lock removal', () => {
    const before = [
      site('a', 'refresh', 'cache', ['mutex']),
      site('b', 'refresh', 'cache', ['mutex']),
    ];
    expect(compare(before, [...before, site('c', 'refresh', 'cache', ['mutex'])]).findings).toEqual(
      [],
    );
    expect(
      compare(before, [site('a', 'refresh', 'cache', []), site('b', 'refresh', 'cache', [])])
        .findings,
    ).toEqual([]);
  });

  it('keeps unknown locksets inconclusive', () => {
    const before = [site('a', 'refresh', 'cache', ['mutex'])];
    const result = compare(before, [
      site('a', 'refresh', 'cache', ['mutex']),
      { ...site('b', 'refresh', 'cache', []), lockSetComplete: false },
    ]);
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([
      {
        operationId: 'refresh',
        stateId: 'cache',
        requiredLockId: 'mutex',
        reason: 'unknown-lock-coverage',
      },
    ]);
  });
});
