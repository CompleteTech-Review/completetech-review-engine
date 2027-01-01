import { describe, expect, it } from 'vitest';
import {
  compareSharedLockModeRegressions,
  type SharedLockAccessSite,
} from '../src/shared-lock-mode-regressions.js';

const location = (file: string, line: number) => ({ file, line, column: 1 });
const access = (
  siteId: string,
  contextId: string,
  lockModes: SharedLockAccessSite['locks'],
  mode: 'read' | 'write' = 'write',
): SharedLockAccessSite => ({
  siteId,
  stateId: 'state',
  contextId,
  mayRunConcurrentlyWith: [contextId === 'reader' ? 'writer' : 'reader'],
  mode,
  locks: lockModes,
  lockSetComplete: true,
  operation: 'ordinary',
  location: location(`${siteId}.ts`, 1),
});
const pair = (before: SharedLockAccessSite[], after: SharedLockAccessSite[]) =>
  compareSharedLockModeRegressions({
    before: { complete: true, accesses: before },
    after: { complete: true, accesses: after },
  });
const exclusivePair = () => [
  access('a', 'reader', [{ lockId: 'rw', mode: 'exclusive' }]),
  access('b', 'writer', [{ lockId: 'rw', mode: 'exclusive' }]),
];

describe('shared lock mode regressions', () => {
  it('reports an exclusive to shared downgrade when a concurrent pair includes a write', () => {
    const before = exclusivePair();
    const after = [
      access('a', 'reader', [{ lockId: 'rw', mode: 'shared' }]),
      access('b', 'writer', [{ lockId: 'rw', mode: 'shared' }]),
    ];
    expect(pair(before, after).findings).toEqual([
      expect.objectContaining({
        stateId: 'state',
        siteIds: ['a', 'b'],
        locations: [location('a.ts', 1), location('b.ts', 1)],
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('ignores shared readers and a pair retaining another common exclusive lock', () => {
    const before = exclusivePair();
    const sharedReaders = [
      access('a', 'reader', [{ lockId: 'rw', mode: 'shared' }], 'read'),
      access('b', 'writer', [{ lockId: 'rw', mode: 'shared' }], 'read'),
    ];
    expect(pair(before, sharedReaders).findings).toEqual([]);

    const secondaryExclusive = [
      access('a', 'reader', [
        { lockId: 'rw', mode: 'shared' },
        { lockId: 'guard', mode: 'exclusive' },
      ]),
      access('b', 'writer', [
        { lockId: 'rw', mode: 'shared' },
        { lockId: 'guard', mode: 'exclusive' },
      ]),
    ];
    expect(pair(before, secondaryExclusive).findings).toEqual([]);
  });

  it('recognizes a known common exclusive lock even when another common mode is unknown', () => {
    const before = exclusivePair();
    const after = [
      access('a', 'reader', [
        { lockId: 'rw', mode: 'shared' },
        { lockId: 'guard', mode: 'exclusive' },
        { lockId: 'uncertain', mode: 'unknown' },
      ]),
      access('b', 'writer', [
        { lockId: 'rw', mode: 'shared' },
        { lockId: 'guard', mode: 'exclusive' },
        { lockId: 'uncertain', mode: 'unknown' },
      ]),
    ];
    expect(pair(before, after)).toMatchObject({ findings: [], inconclusive: [] });
  });

  it('requires identical caller lock identities', () => {
    expect(
      pair(
        [
          access('a', 'reader', [{ lockId: 'rw-a', mode: 'exclusive' }]),
          access('b', 'writer', [{ lockId: 'rw-b', mode: 'exclusive' }]),
        ],
        [
          access('a', 'reader', [{ lockId: 'rw-a', mode: 'shared' }]),
          access('b', 'writer', [{ lockId: 'rw-b', mode: 'shared' }]),
        ],
      ).findings,
    ).toEqual([]);
  });

  it('is independent of access input order', () => {
    const before = exclusivePair();
    const after = [
      access('a', 'reader', [{ lockId: 'rw', mode: 'shared' }]),
      access('b', 'writer', [{ lockId: 'rw', mode: 'shared' }]),
    ];
    expect(pair(before, after).findings).toEqual(
      pair([...before].reverse(), [...after].reverse()).findings,
    );
  });

  it('keeps unknown modes, atomics, and incomplete locksets inconclusive', () => {
    const before = exclusivePair();
    const shared = [
      access('a', 'reader', [{ lockId: 'rw', mode: 'shared' }]),
      access('b', 'writer', [{ lockId: 'rw', mode: 'shared' }]),
    ];
    const cases = [
      [shared[0]!, access('b', 'writer', [{ lockId: 'rw', mode: 'unknown' } as const])],
      [shared[0]!, { ...shared[1]!, operation: 'unsupported-atomic' as const }],
      [shared[0]!, { ...shared[1]!, lockSetComplete: false }],
    ];
    const reasons = ['unknown-lock-mode', 'unsupported-atomic-operation', 'unknown-lock-coverage'];
    cases.forEach((after, index) => {
      const result = pair(before, after);
      expect(result.findings).toEqual([]);
      expect(result.inconclusive[0]?.reason).toBe(reasons[index]);
    });
  });

  it('rejects pair exhaustion at the existing bound', () => {
    const many: SharedLockAccessSite[] = [];
    for (let index = 0; index < 202; index++) {
      many.push(
        access(`a-${index}`, 'reader', [{ lockId: 'rw', mode: 'exclusive' }]),
        access(`b-${index}`, 'writer', [{ lockId: 'rw', mode: 'exclusive' }]),
      );
    }
    expect(() => pair(many, many)).toThrow('invalid normalized input');
  });
});
