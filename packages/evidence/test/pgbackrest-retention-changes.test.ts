import { describe, expect, it } from 'vitest';
import {
  compareBackupRetention,
} from '../src/pgbackrest-retention-changes.js';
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

describe('compareBackupRetention', () => {
  it('compares equivalent durations in different units without reporting a change', () => {
    const requirements = [requirement('main', 'repo1', 'time', 7, 'day')];
    const report = compareBackupRetention({
      before: input(requirements, [declaration('main', 'repo1', 'time', '1', 3, 'week')]),
      after: input(requirements, [declaration('main', 'repo1', 'time', '168', 8, 'hour')]),
    });
    expect(report).toMatchObject({
      newlyUnmet: [],
      persistentShortfalls: [],
      recoveredCoverage: [],
      newlyUnknown: [],
      evidenceLevel: 'model_inferred',
    });
  });

  it('separates newly unmet, persistent, recovered, and newly unknown scopes', () => {
    const requirements = [
      requirement('new', 'repo1', 'full-count', 2),
      requirement('persistent', 'repo1', 'full-count', 3),
      requirement('recovered', 'repo1', 'full-count', 2),
      requirement('unknown', 'repo1', 'full-count', 2),
    ];
    const before = [
      declaration('new', 'repo1', 'full-count', '2', 1),
      declaration('persistent', 'repo1', 'full-count', '1', 2),
      declaration('recovered', 'repo1', 'full-count', '1', 3),
      declaration('unknown', 'repo1', 'full-count', '2', 4),
    ];
    const after = [
      declaration('new', 'repo1', 'full-count', '1', 11),
      declaration('persistent', 'repo1', 'full-count', '2', 12),
      declaration('recovered', 'repo1', 'full-count', '2', 13),
    ];
    const report = compareBackupRetention({
      before: input(requirements, before),
      after: input(requirements, after),
    });

    expect(report.newlyUnmet.map((change) => change.after.stanza)).toEqual(['new']);
    expect(report.persistentShortfalls.map((change) => change.after.stanza)).toEqual([
      'persistent',
    ]);
    expect(report.recoveredCoverage.map((change) => change.after.stanza)).toEqual(['recovered']);
    expect(report.newlyUnknown.map((change) => change.after.stanza)).toEqual(['unknown']);
    expect(report.newlyUnmet[0]).toMatchObject({
      before: { status: 'sufficient', sources: [{ line: 1 }], evidenceLevel: 'model_inferred' },
      after: { status: 'shortfall', sources: [{ line: 11 }], evidenceLevel: 'model_inferred' },
    });
  });

  it('matches exact stanza and repository scope and ignores unrelated declarations', () => {
    const requirements = [requirement('main', 'repo1', 'full-count', 2)];
    const report = compareBackupRetention({
      before: input(requirements, [declaration('main', 'repo1', 'full-count', '2', 1)]),
      after: input(requirements, [
        declaration('other', 'repo1', 'full-count', '1', 9),
        declaration('main', 'repo2', 'full-count', '1', 10),
      ]),
    });
    expect(report.newlyUnknown).toHaveLength(1);
    expect(report.newlyUnknown[0]).toMatchObject({
      before: { status: 'sufficient', stanza: 'main', repository: 'repo1' },
      after: {
        status: 'unknown',
        stanza: 'main',
        repository: 'repo1',
        uncertaintyReasons: ['missing-declaration'],
        sources: [],
      },
    });
  });

  it('keeps conflicting declarations and partial inventories uncertain', () => {
    const requirements = [
      requirement('conflict', 'repo1', 'full-count', 2),
      requirement('partial', 'repo1', 'full-count', 2),
    ];
    const report = compareBackupRetention({
      before: input(requirements, [
        declaration('conflict', 'repo1', 'full-count', '2', 1),
        declaration('partial', 'repo1', 'full-count', '2', 2),
      ]),
      after: input(
        requirements,
        [
          declaration('conflict', 'repo1', 'full-count', '2', 3),
          declaration('conflict', 'repo1', 'full-count', '3', 4),
          declaration('partial', 'repo1', 'full-count', '2', 5),
        ],
        false,
      ),
    });
    expect(report.newlyUnknown.map((change) => change.after.stanza)).toEqual([
      'conflict',
      'partial',
    ]);
    expect(report.newlyUnknown[0]?.after.uncertaintyReasons).toContain('conflicting-declarations');
    expect(report.newlyUnknown[1]?.after.uncertaintyReasons).toContain('incomplete-inventory');
  });

  it('rejects different objectives across revisions', () => {
    expect(() =>
      compareBackupRetention({
        before: input([requirement('main', 'repo1', 'time', 1, 'day')], []),
        after: input([requirement('main', 'repo1', 'time', 2, 'day')], []),
      }),
    ).toThrow(/^invalid normalized input$/);
  });
});
