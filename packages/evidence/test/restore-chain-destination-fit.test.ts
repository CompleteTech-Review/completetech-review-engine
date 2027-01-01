import { describe, expect, it } from 'vitest';
import {
  RESTORE_CHAIN_DESTINATION_FIT_VERSION,
  reviewRestoreChainDestinationFit,
  type RestoreChainDestinationFitInput,
  type RestoreChainInventory,
} from '../src/restore-chain-destination-fit.js';

const target = (backupId: string, chainId = 'orders') => ({ chainId, backupId });
const backup = (
  backupId: string,
  parentBackupId: string | null,
  replicaRepositoryIds = ['local'],
  chainId = 'orders',
) => ({ chainId, backupId, parentBackupId, replicaRepositoryIds });

const local = { destinationId: 'standby', repositoryId: 'local', status: 'reachable' } as const;
const remote = { destinationId: 'standby', repositoryId: 'remote', status: 'unreachable' } as const;

function inventory(overrides: Partial<RestoreChainInventory> = {}): RestoreChainInventory {
  return {
    inventoryComplete: true,
    restoreTargets: [target('daily')],
    backups: [backup('daily', 'delta'), backup('delta', 'full'), backup('full', null)],
    reachability: [local, remote],
    ...overrides,
  };
}

function input(head = inventory(), base = inventory()): RestoreChainDestinationFitInput {
  return { selectedChainId: 'orders', restoreDestinationId: 'standby', base, head };
}

const stranded = inventory({
  backups: [backup('daily', 'delta'), backup('delta', 'full'), backup('full', null, ['remote'])],
});

describe('reviewRestoreChainDestinationFit', () => {
  it('identifies a shared base that still has replicas but loses access for two retained targets', () => {
    const restoreTargets = [target('weekly'), target('daily')];
    const common = [backup('weekly', 'full'), backup('daily', 'delta'), backup('delta', 'full')];
    const reachability = [
      remote,
      { ...remote, repositoryId: 'vault' },
      local,
      { ...remote, destinationId: 'other', status: 'reachable' as const },
    ];
    const revision = (repositories: string[]) =>
      inventory({
        restoreTargets,
        backups: [...common, backup('full', null, repositories)],
        reachability,
      });
    const report = reviewRestoreChainDestinationFit(
      input(revision(['vault', 'remote']), revision(['remote', 'local'])),
    );

    expect(report).toMatchObject({
      agentId: 'recovery-guard',
      checkerVersion: RESTORE_CHAIN_DESTINATION_FIT_VERSION,
      evidenceLevel: 'model_inferred',
      selectedChainId: 'orders',
      restoreDestinationId: 'standby',
      baseInventoryComplete: true,
      headInventoryComplete: true,
    });
    expect(report.limitations.join(' ')).toMatch(/no restore drill/i);
    expect(report.targets.map((t) => t.targetBackupId)).toEqual(['daily', 'weekly']);
    expect(report.targets.map((t) => t.head.members.map((m) => m.backupId))).toEqual([
      ['daily', 'delta', 'full'],
      ['weekly', 'full'],
    ]);
    for (const result of report.targets) {
      expect(result).toMatchObject({
        base: { status: 'fits' },
        head: { status: 'placement-gap', firstInaccessibleBackupId: 'full' },
        newlyInaccessibleBackupId: 'full',
        evidenceLevel: 'model_inferred',
      });
      expect(result.head.members.at(-1)?.replicas).toEqual([
        { repositoryId: 'remote', status: 'unreachable' },
        { repositoryId: 'vault', status: 'unreachable' },
      ]);
    }
  });

  it('accepts a different reachable repository for each member, even alongside unknown copies', () => {
    const head = inventory({
      backups: [
        backup('daily', 'full'),
        backup('full', null, ['remote', 'mirror', 'unlisted', 'mirror']),
      ],
      reachability: [remote, { ...local, repositoryId: 'mirror' }, local],
    });
    const result = reviewRestoreChainDestinationFit(input(head)).targets[0]!;
    expect(result.head.status).toBe('fits');
    expect(result.newlyInaccessibleBackupId).toBeNull();
    expect(result.head.members[1]?.replicas).toEqual([
      { repositoryId: 'mirror', status: 'reachable' },
      { repositoryId: 'remote', status: 'unreachable' },
      { repositoryId: 'unlisted', status: 'unknown' },
    ]);
  });

  it('uses only explicit access from the selected destination to the replica repository', () => {
    const revision = inventory({
      backups: [backup('daily', null, ['remote'])],
      reachability: [remote, { ...local, destinationId: 'remote', repositoryId: 'standby' }],
    });
    const supplied = input(revision, revision);
    const assess = (restoreDestinationId: string) =>
      reviewRestoreChainDestinationFit({ ...supplied, restoreDestinationId }).targets[0]?.head;
    expect(assess('standby')?.status).toBe('placement-gap');
    expect(assess('remote')).toMatchObject({ status: 'unknown', reason: 'unknown-reachability' });
  });

  it('reports the nearest gap in parent order when only destination reachability changes', () => {
    const backups = [
      backup('a-root', null, ['remote']),
      backup('z-parent', 'a-root', ['remote']),
      backup('daily', 'z-parent'),
    ];
    const base = inventory({ backups, reachability: [local, { ...remote, status: 'reachable' }] });
    const head = inventory({ backups });
    expect(reviewRestoreChainDestinationFit(input(head, base)).targets[0]).toMatchObject({
      newlyInaccessibleBackupId: 'z-parent',
      head: { status: 'placement-gap', firstInaccessibleBackupId: 'z-parent' },
    });
  });

  it('checks the target itself and distinguishes empty placements from a missing backup', () => {
    const head = inventory({ backups: [backup('daily', null, [])] });
    expect(reviewRestoreChainDestinationFit(input(head)).targets[0]).toMatchObject({
      newlyInaccessibleBackupId: 'daily',
      head: { status: 'placement-gap', members: [{ backupId: 'daily', replicas: [] }] },
    });
  });

  it('uses only retained targets and follows the selected chain independently at head', () => {
    const base = inventory({
      restoreTargets: [target('daily'), target('removed'), target('other', 'metrics')],
    });
    const head = inventory({
      restoreTargets: [
        target('added'),
        target('daily'),
        target('removed', 'metrics'),
        target('other', 'metrics'),
      ],
      backups: [
        backup('daily', 'full'),
        backup('full', null, ['remote']),
        backup('delta', 'delta'),
        backup('daily', null, ['local'], 'metrics'),
        backup('full', null, ['local'], 'metrics'),
        backup('other', 'other', ['remote'], 'metrics'),
      ],
    });
    const report = reviewRestoreChainDestinationFit(input(head, base));
    expect(report.targets).toMatchObject([
      {
        targetBackupId: 'daily',
        newlyInaccessibleBackupId: 'full',
        head: { members: [{ backupId: 'daily' }, { backupId: 'full' }] },
      },
    ]);
    expect(
      reviewRestoreChainDestinationFit({ ...input(head, base), selectedChainId: 'unused' }).targets,
    ).toEqual([]);
  });

  it.each([
    ['missing-target', 'daily', inventory({ backups: [] })],
    [
      'missing-parent',
      'full',
      inventory({
        backups: [backup('daily', 'full', ['remote']), backup('full', null, ['local'], 'metrics')],
      }),
    ],
    [
      'cycle',
      'delta',
      inventory({
        backups: [
          backup('daily', 'delta'),
          backup('delta', 'full', ['remote']),
          backup('full', 'delta'),
        ],
      }),
    ],
    ['cycle', 'daily', inventory({ backups: [backup('daily', 'daily')] })],
    ['unknown-reachability', 'full', inventory({ ...stranded, reachability: [local] })],
    [
      'unknown-reachability',
      'full',
      inventory({
        backups: [backup('daily', 'full'), backup('full', null, ['remote', 'maybe'])],
        reachability: [local, remote, { ...remote, repositoryId: 'maybe', status: 'unknown' }],
      }),
    ],
  ] as const)('keeps %s at %s distinct from a placement gap', (reason, backupId, uncertain) => {
    const result = reviewRestoreChainDestinationFit(input(uncertain)).targets[0]!;
    expect(result.head).toMatchObject({ status: 'unknown', reason, backupId });
    expect(result.newlyInaccessibleBackupId).toBeNull();
    expect(
      reviewRestoreChainDestinationFit(input(stranded, uncertain)).targets[0]
        ?.newlyInaccessibleBackupId,
    ).toBeNull();
  });

  it('requires complete inventories on both sides for a new gap', () => {
    const head = reviewRestoreChainDestinationFit(input({ ...stranded, inventoryComplete: false }));
    expect(head.headInventoryComplete).toBe(false);
    expect(head.targets[0]).toMatchObject({
      head: { status: 'unknown', reason: 'incomplete-inventory' },
      newlyInaccessibleBackupId: null,
    });
    const base = reviewRestoreChainDestinationFit(
      input(stranded, inventory({ inventoryComplete: false })),
    );
    expect(base.baseInventoryComplete).toBe(false);
    expect(base.targets[0]).toMatchObject({
      base: { status: 'unknown', reason: 'incomplete-inventory' },
      head: { status: 'placement-gap' },
      newlyInaccessibleBackupId: null,
    });
  });

  it('does not label persistent or repaired gaps as new', () => {
    for (const head of [stranded, inventory()]) {
      const result = reviewRestoreChainDestinationFit(input(head, stranded)).targets[0]!;
      expect(result.base.status).toBe('placement-gap');
      expect(result.newlyInaccessibleBackupId).toBeNull();
    }
  });

  it('orders output deterministically, ignores extra properties and leaves input unchanged', () => {
    const extra = { note: 'omit this text' };
    const supplied = {
      ...input(),
      ...extra,
      head: {
        ...inventory(),
        restoreTargets: [{ ...target('delta'), ...extra }, target('daily')],
        backups: [
          { ...backup('full', null, ['remote', 'local']), ...extra },
          ...inventory().backups.slice(0, 2),
        ],
        reachability: [{ ...remote, ...extra }, local],
      },
      base: inventory({ restoreTargets: [target('daily'), target('delta')] }),
    };
    const before = structuredClone(supplied);
    const report = reviewRestoreChainDestinationFit(supplied);
    expect(supplied).toEqual(before);
    expect(JSON.stringify(report)).not.toContain(extra.note);
    const reverse = (revision: RestoreChainInventory) => ({
      ...revision,
      restoreTargets: revision.restoreTargets.toReversed(),
      backups: revision.backups
        .toReversed()
        .map((b) => ({ ...b, replicaRepositoryIds: b.replicaRepositoryIds.toReversed() })),
      reachability: revision.reachability.toReversed(),
    });
    expect(
      reviewRestoreChainDestinationFit(input(reverse(supplied.head), reverse(supplied.base))),
    ).toEqual(report);
  });
});

describe('normalized input and traversal limits', () => {
  const invalid = /^invalid normalized input$/;

  it('rejects ambiguous, malformed and sparse data without echoing supplied values', () => {
    const bad = 'invalid/id';
    for (const value of [
      null,
      { ...input(), base: null },
      { ...input(), selectedChainId: bad },
      { ...input(), restoreDestinationId: 'x'.repeat(129) },
      ...[
        { inventoryComplete: 'false' },
        { restoreTargets: [target('daily'), target('daily')] },
        { restoreTargets: [target(bad)] },
        { backups: [backup('daily', null), backup('daily', 'other')] },
        { backups: [backup('daily', bad)] },
        { backups: [{ ...target('daily'), replicaRepositoryIds: [] }] },
        { backups: [{ ...target('daily'), parentBackupId: null }] },
        { backups: [backup('daily', null, [bad], 'other')] },
        { backups: [backup('daily', null, Array<string>(2))] },
        { backups: Array(1) },
        { reachability: [local, { ...local, status: 'unreachable' }] },
        { reachability: [{ ...local, status: 'maybe' }] },
        { reachability: [{ ...local, repositoryId: bad }] },
      ].map((fields) => ({ ...input(), head: { ...inventory(), ...fields } })),
    ]) {
      expect(() =>
        reviewRestoreChainDestinationFit(value as RestoreChainDestinationFitInput),
      ).toThrow(invalid);
    }
  });

  it('bounds collections and raw placements even when rows are unrelated or repeated', () => {
    const ids = Array.from({ length: 1001 }, (_, i) => String(i));
    for (const revision of [
      inventory({ restoreTargets: ids.map((id) => target(id)) }),
      inventory({ backups: ids.map((id) => backup(id, null)) }),
      inventory({ reachability: ids.map((repositoryId) => ({ ...local, repositoryId })) }),
      inventory({ backups: [backup('daily', null, ids)] }),
      inventory({
        backups: ids
          .slice(0, 11)
          .map((id) => backup(id, null, Array<string>(1000).fill('local'), 'other')),
      }),
    ]) {
      expect(() => reviewRestoreChainDestinationFit(input(revision))).toThrow(invalid);
    }
  });

  it('walks a deep chain iteratively and bounds total visits across shared paths', () => {
    const chain = Array.from({ length: 1000 }, (_, i) =>
      // Keep projected replica count below its own limit, even for eleven walks.
      backup(String(i), i ? String(i - 1) : null, i < 100 ? [] : ['local']),
    );
    const revision = (count: number) =>
      inventory({
        backups: chain,
        restoreTargets: chain.slice(-count).map((b) => target(b.backupId)),
      });
    const report = reviewRestoreChainDestinationFit(input(revision(10), revision(10)));
    expect(report.targets.at(-1)?.head.members).toHaveLength(1000);
    expect(() => reviewRestoreChainDestinationFit(input(revision(11), revision(11)))).toThrow(
      invalid,
    );
  });

  it('bounds the replica evidence repeated across targets sharing one base', () => {
    const leaves = Array.from({ length: 11 }, (_, i) => backup(String(i), 'full'));
    const revision = inventory({
      backups: [
        ...leaves,
        backup(
          'full',
          null,
          Array.from({ length: 1000 }, (_, i) => String(i)),
        ),
      ],
      restoreTargets: leaves.map((b) => target(b.backupId)),
    });
    expect(() => reviewRestoreChainDestinationFit(input(revision, revision))).toThrow(invalid);
  });
});
