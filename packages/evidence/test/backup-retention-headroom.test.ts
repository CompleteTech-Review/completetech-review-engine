import { describe, expect, it } from 'vitest';
import {
  BACKUP_RETENTION_HEADROOM_VERSION,
  measureBackupRetentionHeadroom,
} from '../src/backup-retention-headroom.js';
import type {
  BackupRetentionReviewInput,
  PgBackRestRetentionDeclaration,
  RecoveryRetentionRequirement,
} from '../src/backup-retention-review.js';

const requirement = (
  stanza: string,
  repository: string,
  kind: 'full-count' | 'time',
  quantity: number,
  unit?: 'hour' | 'day' | 'week',
): RecoveryRetentionRequirement => ({
  stanza,
  repository,
  kind,
  quantity,
  ...(unit ? { unit } : {}),
});

const declaration = (
  stanza: string,
  repository: string,
  kind: 'full-count' | 'time',
  quantity: string,
  line: number,
  unit?: 'hour' | 'day' | 'week',
): PgBackRestRetentionDeclaration => ({
  stanza,
  repository,
  kind,
  quantity,
  source: { file: 'conf/pgbackrest.conf', line },
  ...(unit ? { unit } : {}),
});

const input = (
  requirements: readonly RecoveryRetentionRequirement[],
  declarations: readonly PgBackRestRetentionDeclaration[],
  inventoryComplete = true,
): BackupRetentionReviewInput => ({ inventoryComplete, requirements, declarations });

describe('measureBackupRetentionHeadroom', () => {
  it('treats exact equality with the requirement as unchanged zero headroom', () => {
    const requirements = [requirement('main', 'repo1', 'full-count', 4)];
    const report = measureBackupRetentionHeadroom({
      before: input(requirements, [declaration('main', 'repo1', 'full-count', '4', 2)]),
      after: input(requirements, [declaration('main', 'repo1', 'full-count', '4', 7)]),
    });

    expect(report.checkerVersion).toBe(BACKUP_RETENTION_HEADROOM_VERSION);
    expect(report.agentId).toBe('recovery-guard');
    expect(report.evidenceLevel).toBe('model_inferred');
    expect(report.shrinkingHeadroom).toEqual([]);
    expect(report.entries).toHaveLength(1);
    expect(report.entries[0]).toMatchObject({
      stanza: 'main',
      repository: 'repo1',
      kind: 'full-count',
      status: 'unchanged',
      requiredQuantity: 4,
      beforeHeadroom: 0,
      afterHeadroom: 0,
      headroomDelta: 0,
      evidenceLevel: 'model_inferred',
    });
    expect(report.entries[0]).not.toHaveProperty('unit');
    expect(report.limitations.join(' ')).toMatch(/does not demonstrate/i);
  });

  it('normalizes equivalent days, weeks, and hours in requirements and declarations', () => {
    const unchanged = measureBackupRetentionHeadroom({
      before: input(
        [requirement('main', 'repo1', 'time', 1, 'week')],
        [declaration('main', 'repo1', 'time', '2', 3, 'week')],
      ),
      after: input(
        [requirement('main', 'repo1', 'time', 7, 'day')],
        [declaration('main', 'repo1', 'time', '14', 9, 'day')],
      ),
    });

    expect(unchanged.shrinkingHeadroom).toEqual([]);
    expect(unchanged.entries[0]).toMatchObject({
      status: 'unchanged',
      requiredQuantity: 168,
      unit: 'hour',
      beforeHeadroom: 168,
      afterHeadroom: 168,
      headroomDelta: 0,
    });

    const shrinking = measureBackupRetentionHeadroom({
      before: input(
        [requirement('main', 'repo1', 'time', 7, 'day')],
        [declaration('main', 'repo1', 'time', '2', 3, 'week')],
      ),
      after: input(
        [requirement('main', 'repo1', 'time', 168, 'hour')],
        [declaration('main', 'repo1', 'time', '10', 8, 'day')],
      ),
    });

    expect(shrinking.shrinkingHeadroom).toHaveLength(1);
    expect(shrinking.shrinkingHeadroom[0]).toMatchObject({
      stanza: 'main',
      repository: 'repo1',
      kind: 'time',
      status: 'shrinking',
      requiredQuantity: 168,
      unit: 'hour',
      beforeHeadroom: 168,
      afterHeadroom: 72,
      headroomDelta: -96,
      evidenceLevel: 'model_inferred',
    });
  });

  it('distinguishes shrinking, expanded, shortfall, and recovered scopes across repositories', () => {
    const requirements = [
      requirement('main', 'repo2', 'full-count', 2),
      requirement('main', 'repo1', 'full-count', 2),
      requirement('main', 'repo1', 'time', 24, 'hour'),
      requirement('archive', 'repo1', 'full-count', 3),
      requirement('billing', 'repo1', 'full-count', 3),
    ];
    const before = [
      declaration('main', 'repo1', 'full-count', '5', 1),
      declaration('main', 'repo2', 'full-count', '2', 2),
      declaration('main', 'repo1', 'time', '3', 3, 'day'),
      declaration('archive', 'repo1', 'full-count', '4', 4),
      declaration('billing', 'repo1', 'full-count', '2', 5),
    ];
    const after = [
      declaration('main', 'repo1', 'full-count', '3', 11),
      declaration('main', 'repo2', 'full-count', '4', 12),
      declaration('main', 'repo1', 'time', '2', 13, 'day'),
      declaration('archive', 'repo1', 'full-count', '2', 14),
      declaration('billing', 'repo1', 'full-count', '5', 15),
    ];

    const report = measureBackupRetentionHeadroom({
      before: input(requirements, before),
      after: input(requirements, after),
    });

    expect(
      report.entries.map(({ stanza, repository, kind, status }) => [
        stanza,
        repository,
        kind,
        status,
      ]),
    ).toEqual([
      ['archive', 'repo1', 'full-count', 'shortfall'],
      ['billing', 'repo1', 'full-count', 'recovered'],
      ['main', 'repo1', 'full-count', 'shrinking'],
      ['main', 'repo1', 'time', 'shrinking'],
      ['main', 'repo2', 'full-count', 'expanded'],
    ]);

    expect(
      report.shrinkingHeadroom.map(({ stanza, repository, kind, headroomDelta }) => [
        stanza,
        repository,
        kind,
        headroomDelta,
      ]),
    ).toEqual([
      ['main', 'repo1', 'full-count', -2],
      ['main', 'repo1', 'time', -24],
    ]);

    const shortfall = report.entries.find((entry) => entry.stanza === 'archive');
    expect(shortfall).toMatchObject({
      status: 'shortfall',
      beforeHeadroom: 1,
      after: { status: 'shortfall', sources: [{ line: 14 }] },
    });
    expect(shortfall).not.toHaveProperty('afterHeadroom');
    expect(shortfall).not.toHaveProperty('headroomDelta');

    const recovered = report.entries.find((entry) => entry.stanza === 'billing');
    expect(recovered).toMatchObject({
      status: 'recovered',
      afterHeadroom: 2,
      before: { status: 'shortfall', sources: [{ line: 5 }] },
    });
    expect(recovered).not.toHaveProperty('beforeHeadroom');
    expect(recovered).not.toHaveProperty('headroomDelta');
  });

  it('keeps missing declarations, conflicting declarations, and incomplete inventories unknown', () => {
    const requirements = [
      requirement('missing', 'repo1', 'full-count', 2),
      requirement('conflict', 'repo1', 'full-count', 2),
    ];
    const report = measureBackupRetentionHeadroom({
      before: input(requirements, [
        declaration('missing', 'repo1', 'full-count', '5', 1),
        declaration('conflict', 'repo1', 'full-count', '5', 2),
      ]),
      after: input(requirements, [
        declaration('conflict', 'repo1', 'full-count', '4', 10),
        declaration('conflict', 'repo1', 'full-count', '5', 11),
      ]),
    });

    expect(report.shrinkingHeadroom).toEqual([]);
    expect(report.entries.map(({ stanza, status }) => [stanza, status])).toEqual([
      ['conflict', 'unknown'],
      ['missing', 'unknown'],
    ]);
    expect(report.entries[0]?.after.uncertaintyReasons).toContain('conflicting-declarations');
    expect(report.entries[1]?.after.uncertaintyReasons).toContain('missing-declaration');

    const partial = measureBackupRetentionHeadroom({
      before: input(
        [requirement('main', 'repo1', 'full-count', 2)],
        [declaration('main', 'repo1', 'full-count', '5', 1)],
      ),
      after: input(
        [requirement('main', 'repo1', 'full-count', 2)],
        [declaration('main', 'repo1', 'full-count', '3', 2)],
        false,
      ),
    });

    expect(partial.shrinkingHeadroom).toEqual([]);
    expect(partial.entries[0]).toMatchObject({
      status: 'unknown',
      beforeHeadroom: 3,
      after: { status: 'unknown', uncertaintyReasons: ['incomplete-inventory'] },
    });
    expect(partial.entries[0]).not.toHaveProperty('afterHeadroom');
    expect(partial.entries[0]).not.toHaveProperty('headroomDelta');
  });

  it('merges duplicate equivalent observations deterministically', () => {
    const requirements = [requirement('main', 'repo1', 'time', 7, 'day')];
    const report = measureBackupRetentionHeadroom({
      before: input(requirements, [
        declaration('main', 'repo1', 'time', '2', 20, 'week'),
        declaration('main', 'repo1', 'time', '14', 5, 'day'),
      ]),
      after: input(requirements, [
        declaration('main', 'repo1', 'time', '240', 30, 'hour'),
        declaration('main', 'repo1', 'time', '10', 12, 'day'),
      ]),
    });

    expect(report.shrinkingHeadroom).toHaveLength(1);
    expect(report.shrinkingHeadroom[0]).toMatchObject({
      status: 'shrinking',
      beforeHeadroom: 168,
      afterHeadroom: 72,
      headroomDelta: -96,
      before: { sources: [{ line: 5 }, { line: 20 }] },
      after: { sources: [{ line: 12 }, { line: 30 }] },
    });
  });

  it('handles large valid quantities without precision loss and rejects unsafe products', () => {
    const requirements = [requirement('main', 'repo1', 'time', 999_999_990, 'week')];
    const report = measureBackupRetentionHeadroom({
      before: input(requirements, [declaration('main', 'repo1', 'time', '999999999', 1, 'week')]),
      after: input(requirements, [declaration('main', 'repo1', 'time', '999999998', 2, 'week')]),
    });

    expect(report.shrinkingHeadroom).toHaveLength(1);
    expect(report.shrinkingHeadroom[0]).toMatchObject({
      status: 'shrinking',
      requiredQuantity: 999_999_990 * 168,
      unit: 'hour',
      beforeHeadroom: 9 * 168,
      afterHeadroom: 8 * 168,
      headroomDelta: -168,
    });

    expect(() =>
      measureBackupRetentionHeadroom({
        before: input([requirement('main', 'repo1', 'time', Number.MAX_SAFE_INTEGER, 'week')], []),
        after: input([requirement('main', 'repo1', 'time', Number.MAX_SAFE_INTEGER, 'week')], []),
      }),
    ).toThrow(/^invalid normalized input$/);
  });

  it('rejects changed objectives and malformed inputs generically', () => {
    expect(() =>
      measureBackupRetentionHeadroom({
        before: input([requirement('main', 'repo1', 'time', 7, 'day')], []),
        after: input([requirement('main', 'repo1', 'time', 8, 'day')], []),
      }),
    ).toThrow(/^invalid normalized input$/);

    expect(() =>
      measureBackupRetentionHeadroom({
        before: input([requirement('main', 'repo1', 'full-count', 2)], []),
        after: input([requirement('main', 'repo1', 'time', 2, 'day')], []),
      }),
    ).toThrow(/^invalid normalized input$/);

    expect(() =>
      measureBackupRetentionHeadroom({
        before: input([requirement('main', 'repo1', 'full-count', 2)], []),
        after: input([], []),
      }),
    ).toThrow(/^invalid normalized input$/);

    expect(() =>
      measureBackupRetentionHeadroom(
        null as unknown as Parameters<typeof measureBackupRetentionHeadroom>[0],
      ),
    ).toThrow(/^invalid normalized input$/);
  });

  it('does not mutate inputs and ignores declaration-only scopes without objectives', () => {
    const reqs = [requirement('main', 'repo1', 'full-count', 2)];
    const beforeDecls = [
      declaration('main', 'repo1', 'full-count', '4', 1),
      declaration('extra', 'repo9', 'full-count', '10', 2),
    ];
    const afterDecls = [
      declaration('main', 'repo1', 'full-count', '3', 3),
      declaration('extra', 'repo9', 'full-count', '1', 4),
    ];
    const snapshot = JSON.stringify({ reqs, beforeDecls, afterDecls });
    const report = measureBackupRetentionHeadroom({
      before: input(reqs, beforeDecls),
      after: input(reqs, afterDecls),
    });

    expect(JSON.stringify({ reqs, beforeDecls, afterDecls })).toBe(snapshot);
    expect(report.entries).toHaveLength(1);
    expect(report.entries[0]?.stanza).toBe('main');
    expect(report.shrinkingHeadroom.map((entry) => entry.stanza)).toEqual(['main']);
  });
});
