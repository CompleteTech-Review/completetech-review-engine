import { describe, expect, it } from 'vitest';
import {
  compareLockIdentityReplacements,
  MAX_LOCK_IDENTITY_ACCESSES,
  MAX_LOCK_IDENTITY_PAIRS,
  MAX_LOCKS_PER_ACCESS,
  type LockGuard,
  type LockIdentityAccess,
} from '../src/lock-identity-replacement.js';
import { NormalizationError } from '../src/sarif.js';

const loc = (file: string, line: number, column = 1) => ({ file, line, column });

const shared = (instanceId: string): LockGuard => ({ instanceId, lifetime: 'shared' });
const perCall = (instanceId: string): LockGuard => ({ instanceId, lifetime: 'per-call' });
const unknown = (instanceId: string): LockGuard => ({ instanceId, lifetime: 'unknown' });

const access = (
  accessId: string,
  stateId: string,
  mode: 'read' | 'write',
  locks: LockGuard[],
  file = `${accessId}.ts`,
  line = 10,
  column = 3,
): LockIdentityAccess => ({
  accessId,
  stateId,
  mode,
  locks,
  location: loc(file, line, column),
});

const compare = (before: LockIdentityAccess[], after: LockIdentityAccess[]) =>
  compareLockIdentityReplacements({
    before: { complete: true, accesses: before },
    after: { complete: true, accesses: after },
  });

describe('lock identity replacement', () => {
  it('reports conflicting write/write and read/write pairs that lose their last common shared lock to per-call construction', () => {
    const writeWrite = compare(
      [
        access('a', 'cache', 'write', [shared('mutex-a')], 'src/a.ts', 12, 4),
        access('b', 'cache', 'write', [shared('mutex-a')], 'src/b.ts', 27, 8),
      ],
      [
        access('a', 'cache', 'write', [perCall('mutex-a')], 'src/a.ts', 14, 4),
        access('b', 'cache', 'write', [perCall('mutex-a')], 'src/b.ts', 29, 8),
      ],
    );
    expect(writeWrite.evidenceLevel).toBe('model_inferred');
    expect(writeWrite.inconclusive).toEqual([]);
    expect(writeWrite.truncated).toBe(false);
    expect(writeWrite.findings).toEqual([
      {
        stateId: 'cache',
        accessIds: ['a', 'b'],
        lostLockIds: ['mutex-a'],
        locations: [loc('src/a.ts', 14, 4), loc('src/b.ts', 29, 8)],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(writeWrite.summary).not.toMatch(/runtime race|race occurred|confirmed race/i);

    const readWrite = compare(
      [
        access('reader', 'cache', 'read', [shared('mutex-a')], 'src/read.ts', 5, 2),
        access('writer', 'cache', 'write', [shared('mutex-a')], 'src/write.ts', 9, 2),
      ],
      [
        access('reader', 'cache', 'read', [perCall('mutex-a-1')], 'src/read.ts', 5, 2),
        access('writer', 'cache', 'write', [perCall('mutex-a-2')], 'src/write.ts', 9, 2),
      ],
    );
    expect(readWrite.findings).toEqual([
      {
        stateId: 'cache',
        accessIds: ['reader', 'writer'],
        lostLockIds: ['mutex-a'],
        locations: [loc('src/read.ts', 5, 2), loc('src/write.ts', 9, 2)],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports when only one side switches a shared lock instance to per-call construction', () => {
    const result = compare(
      [
        access('a', 'queue', 'write', [shared('q-lock')]),
        access('b', 'queue', 'write', [shared('q-lock')]),
      ],
      [
        access('a', 'queue', 'write', [shared('q-lock')]),
        access('b', 'queue', 'write', [perCall('q-lock')]),
      ],
    );
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.lostLockIds).toEqual(['q-lock']);
  });

  it('does not report a pair when another shared guard is preserved', () => {
    const result = compare(
      [
        access('a', 'cache', 'write', [shared('inner'), shared('outer')]),
        access('b', 'cache', 'write', [shared('inner'), shared('outer')]),
      ],
      [
        access('a', 'cache', 'write', [perCall('inner'), shared('outer')]),
        access('b', 'cache', 'write', [perCall('inner'), shared('outer')]),
      ],
    );
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('ignores read-only pairs', () => {
    const result = compare(
      [
        access('a', 'cache', 'read', [shared('mutex-a')]),
        access('b', 'cache', 'read', [shared('mutex-a')]),
      ],
      [
        access('a', 'cache', 'read', [perCall('mutex-a')]),
        access('b', 'cache', 'read', [perCall('mutex-a')]),
      ],
    );
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('ignores pairs across different states, without a prior shared lock, or that drop all locks', () => {
    expect(
      compare(
        [
          access('a', 'state-1', 'write', [shared('mutex-a')]),
          access('b', 'state-2', 'write', [shared('mutex-a')]),
        ],
        [
          access('a', 'state-1', 'write', [perCall('mutex-a')]),
          access('b', 'state-2', 'write', [perCall('mutex-a')]),
        ],
      ).findings,
    ).toEqual([]);

    expect(
      compare(
        [
          access('a', 'state-1', 'write', [perCall('mutex-a')]),
          access('b', 'state-1', 'write', [perCall('mutex-a')]),
        ],
        [
          access('a', 'state-1', 'write', [perCall('mutex-a')]),
          access('b', 'state-1', 'write', [perCall('mutex-a')]),
        ],
      ).findings,
    ).toEqual([]);

    expect(
      compare(
        [
          access('a', 'state-1', 'write', [shared('mutex-a')]),
          access('b', 'state-1', 'write', [shared('mutex-a')]),
        ],
        [
          access('a', 'state-1', 'write', []),
          access('b', 'state-1', 'write', [perCall('mutex-a')]),
        ],
      ).findings,
    ).toEqual([]);
  });

  it('marks unknown aliasing inconclusive when no shared guard remains', () => {
    const result = compare(
      [
        access('a', 'cache', 'write', [shared('mutex-a')]),
        access('b', 'cache', 'write', [shared('mutex-a')]),
      ],
      [
        access('a', 'cache', 'write', [unknown('maybe-mutex')]),
        access('b', 'cache', 'write', [unknown('maybe-mutex')]),
      ],
    );
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([
      {
        stateId: 'cache',
        accessIds: ['a', 'b'],
        reason: 'unknown-aliasing',
      },
    ]);

    const preserved = compare(
      [
        access('a', 'cache', 'write', [shared('outer'), shared('inner')]),
        access('b', 'cache', 'write', [shared('outer'), shared('inner')]),
      ],
      [
        access('a', 'cache', 'write', [shared('outer'), unknown('inner')]),
        access('b', 'cache', 'write', [shared('outer'), unknown('inner')]),
      ],
    );
    expect(preserved.findings).toEqual([]);
    expect(preserved.inconclusive).toEqual([]);
  });

  it('marks incomplete snapshots inconclusive without emitting pair findings', () => {
    const result = compareLockIdentityReplacements({
      before: {
        complete: false,
        accesses: [
          access('a', 'cache', 'write', [shared('mutex-a')]),
          access('b', 'cache', 'write', [shared('mutex-a')]),
        ],
      },
      after: {
        complete: true,
        accesses: [
          access('a', 'cache', 'write', [perCall('mutex-a')]),
          access('b', 'cache', 'write', [perCall('mutex-a')]),
        ],
      },
    });
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([{ reason: 'incomplete-snapshot' }]);
  });

  it('is deterministic under reordered inputs and deduplicates exact duplicates', () => {
    const beforeA = access('a', 'cache', 'write', [shared('m1'), shared('m2')]);
    const beforeB = access('b', 'cache', 'write', [shared('m2'), shared('m1')]);
    const beforeC = access('c', 'ledger', 'write', [shared('l1')]);
    const beforeD = access('d', 'ledger', 'write', [shared('l1')]);

    const afterA = access('a', 'cache', 'write', [perCall('m1'), perCall('m2')]);
    const afterB = access('b', 'cache', 'write', [perCall('m2'), perCall('m1')]);
    const afterC = access('c', 'ledger', 'write', [perCall('l1')]);
    const afterD = access('d', 'ledger', 'write', [perCall('l1')]);

    const canonical = compare(
      [beforeA, beforeB, beforeC, beforeD],
      [afterA, afterB, afterC, afterD],
    );
    const reorderedAndDuped = compare(
      [
        beforeD,
        beforeB,
        beforeA,
        beforeB,
        beforeC,
        access('a', 'cache', 'write', [shared('m2'), shared('m1'), shared('m1')]),
      ],
      [
        afterC,
        afterD,
        afterB,
        afterA,
        afterD,
        access('b', 'cache', 'write', [perCall('m1'), perCall('m2'), perCall('m2')]),
      ],
    );

    expect(reorderedAndDuped).toEqual(canonical);
    expect(canonical.findings.map((finding) => finding.accessIds)).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });

  it('rejects conflicting duplicate access IDs and malformed inputs', () => {
    expect(() =>
      compare(
        [
          access('a', 'cache', 'write', [shared('m1')]),
          access('a', 'cache', 'read', [shared('m1')]),
        ],
        [],
      ),
    ).toThrow(NormalizationError);

    expect(() => compare([access('bad\nid', 'cache', 'write', [shared('m1')])], [])).toThrow(
      NormalizationError,
    );

    expect(() =>
      compare([access('a', 'cache', 'write', [shared('m1')], 'src/a.ts', 0, 1)], []),
    ).toThrow(NormalizationError);
  });

  it('enforces access, lock-per-access, and pair-generation size limits', () => {
    const tooManyAccesses = Array.from({ length: MAX_LOCK_IDENTITY_ACCESSES + 1 }, (_, i) =>
      access(`a-${i}`, `state-${i}`, 'write', [shared('m')]),
    );
    expect(() => compare(tooManyAccesses, [])).toThrow(NormalizationError);

    try {
      compare(tooManyAccesses, []);
    } catch (error) {
      expect(error).toBeInstanceOf(NormalizationError);
      expect((error as NormalizationError).reason).toBe('size_limit');
    }

    const tooManyLocks = Array.from({ length: MAX_LOCKS_PER_ACCESS + 1 }, (_, i) =>
      shared(`lock-${i}`),
    );
    expect(() => compare([access('a', 'cache', 'write', tooManyLocks)], [])).toThrow(
      NormalizationError,
    );

    // 201 accesses in the same state produce 201 * 200 / 2 = 20,100 > MAX_LOCK_IDENTITY_PAIRS (20,000).
    const count = Math.ceil((1 + Math.sqrt(1 + 8 * MAX_LOCK_IDENTITY_PAIRS)) / 2) + 1;
    const denseState = Array.from({ length: count }, (_, i) =>
      access(`s-${String(i).padStart(4, '0')}`, 'hot-state', 'write', [shared('m')]),
    );
    try {
      compare(denseState, denseState);
      expect.fail('expected pair limit error');
    } catch (error) {
      expect(error).toBeInstanceOf(NormalizationError);
      expect((error as NormalizationError).reason).toBe('size_limit');
    }
  });
});
