import { describe, expect, it } from 'vitest';
import {
  LOCK_PROTECTED_SNAPSHOT_CONSISTENCY_VERSION,
  compareLockProtectedSnapshotConsistency,
  type CompositeReadSite,
  type ConsistencyGroupDeclaration,
  type HeldLockAcquisition,
  type LockProtectedSnapshotConsistencyInput,
} from '../src/lock-protected-snapshot-consistency.js';
import { NormalizationError } from '../src/sarif.js';

const loc = (file: string, line: number, column = 1) => ({ file, line, column });

const lock = (lockId: string, acquisitionId: string): HeldLockAcquisition => ({
  lockId,
  acquisitionId,
});

const read = (
  siteId: string,
  groupId: string,
  fieldId: string,
  order: number,
  heldLocks: readonly HeldLockAcquisition[],
  overrides: Partial<CompositeReadSite> = {},
): CompositeReadSite => ({
  siteId,
  groupId,
  fieldId,
  actorId: 'reader-a',
  pathId: 'path-main',
  order,
  heldLocks,
  lockSetComplete: true,
  location: loc(`src/${siteId}.ts`, order + 10, 4),
  ...overrides,
});

const accountGroup: ConsistencyGroupDeclaration = {
  groupId: 'account-balance',
  fieldIds: ['available', 'pending'],
};

const run = (
  beforeReads: readonly CompositeReadSite[],
  afterReads: readonly CompositeReadSite[],
  groups: readonly ConsistencyGroupDeclaration[] = [accountGroup],
  complete = { before: true, after: true },
) =>
  compareLockProtectedSnapshotConsistency({
    groups,
    before: { complete: complete.before, reads: beforeReads },
    after: { complete: complete.after, reads: afterReads },
  });

describe('lock-protected snapshot consistency', () => {
  it('flags loss of a shared uninterrupted acquisition when each field remains individually locked', () => {
    const result = run(
      [
        read('r1', 'account-balance', 'available', 0, [lock('acct-mu', 'acq-1')]),
        read('r2', 'account-balance', 'pending', 1, [lock('acct-mu', 'acq-1')]),
      ],
      [
        read('r1', 'account-balance', 'available', 0, [lock('available-mu', 'acq-10')]),
        read('r2', 'account-balance', 'pending', 1, [lock('pending-mu', 'acq-20')]),
      ],
    );

    expect(result.checkerVersion).toBe(LOCK_PROTECTED_SNAPSHOT_CONSISTENCY_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.truncated).toBe(false);
    expect(result.inconclusive).toEqual([]);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toEqual({
      groupId: 'account-balance',
      actorId: 'reader-a',
      pathId: 'path-main',
      reason: 'lost-shared-acquisition',
      individuallyProtected: true,
      beforeSharedAcquisitions: [lock('acct-mu', 'acq-1')],
      afterSharedLockIds: [],
      beforeSites: [
        {
          siteId: 'r1',
          fieldId: 'available',
          order: 0,
          heldLocks: [lock('acct-mu', 'acq-1')],
          location: loc('src/r1.ts', 10, 4),
        },
        {
          siteId: 'r2',
          fieldId: 'pending',
          order: 1,
          heldLocks: [lock('acct-mu', 'acq-1')],
          location: loc('src/r2.ts', 11, 4),
        },
      ],
      afterSites: [
        {
          siteId: 'r1',
          fieldId: 'available',
          order: 0,
          heldLocks: [lock('available-mu', 'acq-10')],
          location: loc('src/r1.ts', 10, 4),
        },
        {
          siteId: 'r2',
          fieldId: 'pending',
          order: 1,
          heldLocks: [lock('pending-mu', 'acq-20')],
          location: loc('src/r2.ts', 11, 4),
        },
      ],
      evidenceLevel: 'model_inferred',
    });
    expect(result.summary.toLowerCase()).not.toContain('race occurred');
    expect(result.summary.toLowerCase()).not.toContain('confirmed race');
  });

  it('distinguishes release and reacquire of the same lock from losing the lock completely', () => {
    const result = run(
      [
        read('r1', 'account-balance', 'available', 0, [lock('acct-mu', 'acq-1')]),
        read('r2', 'account-balance', 'pending', 1, [lock('acct-mu', 'acq-1')]),
      ],
      [
        read('r1', 'account-balance', 'available', 0, [lock('acct-mu', 'acq-2')]),
        read('r2', 'account-balance', 'pending', 1, [lock('acct-mu', 'acq-3')]),
      ],
    );

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      groupId: 'account-balance',
      reason: 'lock-release-and-reacquire',
      individuallyProtected: true,
      beforeSharedAcquisitions: [lock('acct-mu', 'acq-1')],
      afterSharedLockIds: ['acct-mu'],
      evidenceLevel: 'model_inferred',
    });
  });

  it('supports nested locks when one outer shared acquisition stays intact', () => {
    const result = run(
      [
        read('r1', 'account-balance', 'available', 0, [
          lock('outer-mu', 'outer-1'),
          lock('inner-a', 'inner-1'),
        ]),
        read('r2', 'account-balance', 'pending', 1, [
          lock('outer-mu', 'outer-1'),
          lock('inner-b', 'inner-2'),
        ]),
      ],
      [
        read('r1', 'account-balance', 'available', 0, [
          lock('outer-mu', 'outer-9'),
          lock('inner-a', 'inner-3'),
        ]),
        read('r2', 'account-balance', 'pending', 1, [
          lock('outer-mu', 'outer-9'),
          lock('inner-c', 'inner-4'),
        ]),
      ],
    );

    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('flags nested locks when the shared outer acquisition is split or dropped', () => {
    const result = run(
      [
        read('r1', 'account-balance', 'available', 0, [
          lock('outer-mu', 'outer-1'),
          lock('inner-a', 'inner-1'),
        ]),
        read('r2', 'account-balance', 'pending', 1, [
          lock('outer-mu', 'outer-1'),
          lock('inner-b', 'inner-2'),
        ]),
      ],
      [
        read('r1', 'account-balance', 'available', 0, [
          lock('outer-mu', 'outer-2'),
          lock('inner-a', 'inner-3'),
        ]),
        read('r2', 'account-balance', 'pending', 1, [
          lock('outer-mu', 'outer-3'),
          lock('inner-b', 'inner-4'),
        ]),
      ],
    );

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.reason).toBe('lock-release-and-reacquire');
    expect(result.findings[0]?.afterSharedLockIds).toEqual(['outer-mu']);
  });

  it('treats independent consistency groups separately', () => {
    const profileGroup: ConsistencyGroupDeclaration = {
      groupId: 'profile',
      fieldIds: ['name', 'email'],
    };

    const result = run(
      [
        read('a1', 'account-balance', 'available', 0, [lock('acct-mu', 'a-1')]),
        read('a2', 'account-balance', 'pending', 1, [lock('acct-mu', 'a-1')]),
        read('p1', 'profile', 'name', 2, [lock('profile-mu', 'p-1')]),
        read('p2', 'profile', 'email', 3, [lock('profile-mu', 'p-1')]),
      ],
      [
        read('a1', 'account-balance', 'available', 0, [lock('acct-mu', 'a-2')]),
        read('a2', 'account-balance', 'pending', 1, [lock('acct-mu', 'a-2')]),
        read('p1', 'profile', 'name', 2, [lock('profile-mu', 'p-2')]),
        read('p2', 'profile', 'email', 3, [lock('profile-mu', 'p-3')]),
      ],
      [accountGroup, profileGroup],
    );

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.groupId).toBe('profile');
  });

  it('keeps separate branches and actors independent', () => {
    const result = run(
      [
        read('b1-fast', 'account-balance', 'available', 0, [lock('mu', 'f-1')], {
          pathId: 'branch-fast',
        }),
        read('b2-fast', 'account-balance', 'pending', 1, [lock('mu', 'f-1')], {
          pathId: 'branch-fast',
        }),
        read('b1-slow', 'account-balance', 'available', 0, [lock('mu', 's-1')], {
          pathId: 'branch-slow',
        }),
        read('b2-slow', 'account-balance', 'pending', 1, [lock('mu', 's-1')], {
          pathId: 'branch-slow',
        }),
        read('w1', 'account-balance', 'available', 0, [lock('mu', 'w-1')], {
          actorId: 'writer',
        }),
        read('w2', 'account-balance', 'pending', 1, [lock('mu', 'w-1')], {
          actorId: 'writer',
        }),
      ],
      [
        read('b1-fast', 'account-balance', 'available', 0, [lock('mu', 'f-2')], {
          pathId: 'branch-fast',
        }),
        read('b2-fast', 'account-balance', 'pending', 1, [lock('mu', 'f-2')], {
          pathId: 'branch-fast',
        }),
        read('b1-slow', 'account-balance', 'available', 0, [lock('mu', 's-2')], {
          pathId: 'branch-slow',
        }),
        read('b2-slow', 'account-balance', 'pending', 1, [lock('mu', 's-3')], {
          pathId: 'branch-slow',
        }),
        read('w1', 'account-balance', 'available', 0, [lock('mu', 'w-2')], {
          actorId: 'writer',
        }),
        read('w2', 'account-balance', 'pending', 1, [lock('mu', 'w-2')], {
          actorId: 'writer',
        }),
      ],
    );

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      actorId: 'reader-a',
      pathId: 'branch-slow',
      reason: 'lock-release-and-reacquire',
    });
  });

  it('does not join reads across separate branches even if they share a lockId', () => {
    const result = run(
      [
        read('r1', 'account-balance', 'available', 0, [lock('mu', 'a-1')], {
          pathId: 'branch-left',
        }),
        read('r2', 'account-balance', 'pending', 1, [lock('mu', 'a-1')], {
          pathId: 'branch-right',
        }),
      ],
      [
        read('r1', 'account-balance', 'available', 0, [], { pathId: 'branch-left' }),
        read('r2', 'account-balance', 'pending', 1, [], { pathId: 'branch-right' }),
      ],
    );

    expect(result.findings).toEqual([]);
  });

  it('does not report unchanged unprotected composite reads', () => {
    const result = run(
      [
        read('r1', 'account-balance', 'available', 0, [lock('mu-a', 'a-1')]),
        read('r2', 'account-balance', 'pending', 1, [lock('mu-b', 'b-1')]),
      ],
      [
        read('r1', 'account-balance', 'available', 0, [lock('mu-a', 'a-2')]),
        read('r2', 'account-balance', 'pending', 1, [lock('mu-b', 'b-2')]),
      ],
    );

    expect(result.findings).toEqual([]);
  });

  it('reports incomplete snapshots and incomplete per-site lock inventories as inconclusive', () => {
    const incompleteSnapshot = run(
      [read('r1', 'account-balance', 'available', 0, [lock('mu', 'a-1')])],
      [read('r1', 'account-balance', 'available', 0, [])],
      [accountGroup],
      { before: false, after: true },
    );
    expect(incompleteSnapshot.findings).toEqual([]);
    expect(incompleteSnapshot.inconclusive).toEqual([{ reason: 'incomplete-snapshot' }]);

    const incompleteSite = run(
      [
        read('r1', 'account-balance', 'available', 0, [lock('mu', 'a-1')]),
        read('r2', 'account-balance', 'pending', 1, [lock('mu', 'a-1')]),
      ],
      [
        read('r1', 'account-balance', 'available', 0, [lock('mu', 'a-2')], {
          lockSetComplete: false,
        }),
        read('r2', 'account-balance', 'pending', 1, [lock('mu', 'a-3')]),
      ],
    );
    expect(incompleteSite.findings).toEqual([]);
    expect(incompleteSite.inconclusive).toEqual([
      {
        groupId: 'account-balance',
        actorId: 'reader-a',
        pathId: 'path-main',
        reason: 'incomplete-lock-inventory',
      },
    ]);
  });

  it('marks changed site sets and changed field assignments as inconclusive', () => {
    const changedSites = run(
      [
        read('r1', 'account-balance', 'available', 0, [lock('mu', 'a-1')]),
        read('r2', 'account-balance', 'pending', 1, [lock('mu', 'a-1')]),
      ],
      [
        read('r1', 'account-balance', 'available', 0, []),
        read('r3', 'account-balance', 'pending', 1, []),
      ],
    );
    expect(changedSites.findings).toEqual([]);
    expect(changedSites.inconclusive).toEqual([
      {
        groupId: 'account-balance',
        actorId: 'reader-a',
        pathId: 'path-main',
        reason: 'read-site-set-changed',
      },
    ]);

    const changedField = run(
      [
        read('r1', 'account-balance', 'available', 0, [lock('mu', 'a-1')]),
        read('r2', 'account-balance', 'pending', 1, [lock('mu', 'a-1')]),
      ],
      [
        read('r1', 'account-balance', 'pending', 0, []),
        read('r2', 'account-balance', 'available', 1, []),
      ],
    );
    expect(changedField.findings).toEqual([]);
    expect(changedField.inconclusive).toEqual([
      {
        groupId: 'account-balance',
        actorId: 'reader-a',
        pathId: 'path-main',
        reason: 'read-site-field-changed',
      },
    ]);
  });

  it('reports sequences whose site sets shrink, disappear, grow, or appear', () => {
    const before = [
      read('r1', 'account-balance', 'available', 0, [lock('mu', 'a-1')]),
      read('r2', 'account-balance', 'pending', 1, [lock('mu', 'a-1')]),
    ];
    const one = [read('r1', 'account-balance', 'available', 0, [])];
    const three = [...before, read('r3', 'account-balance', 'available', 2, [])];
    for (const [prior, current] of [
      [before, one],
      [before, []],
      [before, three],
      [[], before],
      [one, before],
    ]) {
      const result = run(prior!, current!);
      expect(result.findings).toEqual([]);
      expect(result.inconclusive).toEqual([
        {
          groupId: 'account-balance',
          actorId: 'reader-a',
          pathId: 'path-main',
          reason: 'read-site-set-changed',
        },
      ]);
    }
    expect(run(one, one).inconclusive).toEqual([]);
  });

  it('produces deterministic, frozen output regardless of input ordering', () => {
    const groupB: ConsistencyGroupDeclaration = { groupId: 'z-group', fieldIds: ['f1', 'f2'] };
    const beforeA = [
      read('b2', 'z-group', 'f2', 1, [lock('mu-z', 'z1')]),
      read('a2', 'account-balance', 'pending', 1, [lock('mu-a', 'a1')]),
      read('b1', 'z-group', 'f1', 0, [lock('mu-z', 'z1')]),
      read('a1', 'account-balance', 'available', 0, [lock('mu-a', 'a1')]),
    ];
    const afterA = [
      read('b2', 'z-group', 'f2', 1, []),
      read('a1', 'account-balance', 'available', 0, []),
      read('b1', 'z-group', 'f1', 0, []),
      read('a2', 'account-balance', 'pending', 1, []),
    ];

    const first = run(beforeA, afterA, [groupB, accountGroup]);
    const second = run([...beforeA].reverse(), [...afterA].reverse(), [accountGroup, groupB]);

    expect(first).toEqual(second);
    expect(first.findings.map((finding) => finding.groupId)).toEqual([
      'account-balance',
      'z-group',
    ]);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.findings)).toBe(true);
    expect(Object.isFrozen(first.findings[0])).toBe(true);
    expect(Object.isFrozen(first.findings[0]?.beforeSites)).toBe(true);
  });

  it('rejects malformed, undeclared, conflicting, and over-limit inputs', () => {
    const expectInvalid = (input: unknown) => {
      expect(() =>
        compareLockProtectedSnapshotConsistency(input as LockProtectedSnapshotConsistencyInput),
      ).toThrow(NormalizationError);
    };

    expectInvalid(null);
    expectInvalid({});
    expectInvalid({
      groups: [{ groupId: 'solo', fieldIds: ['only-one'] }],
      before: { complete: true, reads: [] },
      after: { complete: true, reads: [] },
    });
    expectInvalid({
      groups: [accountGroup, accountGroup],
      before: { complete: true, reads: [] },
      after: { complete: true, reads: [] },
    });
    expectInvalid({
      groups: [accountGroup],
      before: {
        complete: true,
        reads: [read('r1', 'unknown-group', 'available', 0, [])],
      },
      after: { complete: true, reads: [] },
    });
    expectInvalid({
      groups: [accountGroup],
      before: {
        complete: true,
        reads: [read('r1', 'account-balance', 'undeclared-field', 0, [])],
      },
      after: { complete: true, reads: [] },
    });
    expectInvalid({
      groups: [accountGroup],
      before: {
        complete: true,
        reads: [
          read('r1', 'account-balance', 'available', 0, []),
          read('r2', 'account-balance', 'pending', 0, []),
        ],
      },
      after: { complete: true, reads: [] },
    });
    expectInvalid({
      groups: [accountGroup],
      before: {
        complete: true,
        reads: [read('r1', 'account-balance', 'available', -1, [])],
      },
      after: { complete: true, reads: [] },
    });
    expectInvalid({
      groups: [accountGroup],
      before: {
        complete: true,
        reads: [
          read('r1', 'account-balance', 'available', 0, [
            lock('mu-a', 'shared-acq'),
            lock('mu-b', 'shared-acq'),
          ]),
        ],
      },
      after: { complete: true, reads: [] },
    });
    expectInvalid({
      groups: [accountGroup],
      before: {
        complete: true,
        reads: [
          read('r1', 'account-balance', 'available', 0, [], {
            location: loc('../escape.ts', 1),
          }),
        ],
      },
      after: { complete: true, reads: [] },
    });
    expectInvalid({
      groups: [accountGroup],
      before: {
        complete: true,
        reads: [
          read('r1', 'account-balance', 'available', 0, [], {
            location: loc('/abs/path.ts', 1),
          }),
        ],
      },
      after: { complete: true, reads: [] },
    });
    expectInvalid({
      groups: [accountGroup],
      before: {
        complete: true,
        reads: [read('bad\nid', 'account-balance', 'available', 0, [])],
      },
      after: { complete: true, reads: [] },
    });
  });

  it('bounds excessive groups and read sites per group', () => {
    const manyGroups = Array.from({ length: 201 }, (_, index) => ({
      groupId: `g-${index}`,
      fieldIds: ['a', 'b'],
    }));
    expect(() => run([], [], manyGroups)).toThrow(NormalizationError);

    const manyReads = Array.from({ length: 101 }, (_, index) =>
      read(`r-${index}`, 'account-balance', index % 2 === 0 ? 'available' : 'pending', index, []),
    );
    expect(() => run(manyReads, [])).toThrow(NormalizationError);
  });
});
