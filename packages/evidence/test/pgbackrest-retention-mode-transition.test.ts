import { describe, expect, it } from 'vitest';
import { comparePgBackRestRetentionModeTransition } from '../src/pgbackrest-retention-mode-transition.js';
import type {
  FullRetentionPolicy,
  PgBackRestRetentionSnapshot,
} from '../src/pgbackrest-retention-mode-transition.js';

const at = '2025-01-10T00:00:00Z';
const source = (line: number) => ({ file: 'conf/pgbackrest.conf', line });
const policy = (
  stanza: string,
  repository: string,
  kind: 'full-count' | 'time',
  quantity: string,
  line: number,
  unit?: 'hour' | 'day' | 'week',
): FullRetentionPolicy => ({
  stanza,
  repository,
  kind,
  quantity,
  source: source(line),
  ...(unit ? { unit } : {}),
});
const snapshot = (
  policies: readonly FullRetentionPolicy[],
  fullBackupTimestamps: readonly string[],
): PgBackRestRetentionSnapshot => ({
  policies,
  backupHistories: [
    ...new Map(
      policies.map(({ stanza, repository }) => [
        JSON.stringify([stanza, repository]),
        { stanza, repository, fullBackupTimestamps },
      ]),
    ).values(),
  ],
  evaluatedAt: at,
});

const scopedSnapshot = (
  policies: readonly FullRetentionPolicy[],
  backupHistories: PgBackRestRetentionSnapshot['backupHistories'],
): PgBackRestRetentionSnapshot => ({ policies, backupHistories, evaluatedAt: at });

describe('comparePgBackRestRetentionModeTransition', () => {
  it('compares irregular backup intervals, retaining the time cutoff backup', () => {
    const backups = [
      '2025-01-01T00:00:00Z',
      '2025-01-04T12:00:00Z',
      '2025-01-07T00:00:00Z',
      '2025-01-08T19:00:00Z',
      '2025-01-09T23:00:00Z',
    ];
    const report = comparePgBackRestRetentionModeTransition({
      before: snapshot([policy('main', 'repo1', 'full-count', '2', 2)], backups),
      after: snapshot([policy('main', 'repo1', 'time', '3', 8, 'day')], backups),
      requiredHorizonHours: 72,
    });
    expect(report.transitions[0]).toMatchObject({
      before: {
        kind: 'full-count',
        status: 'shortfall',
        retainedBackupTimestamps: backups.slice(-2),
      },
      after: {
        kind: 'time',
        status: 'covered',
        retainedBackupTimestamps: backups.slice(1),
        oldestRetainedBackup: '2025-01-04T12:00:00Z',
      },
      coverageChanged: true,
      evidenceLevel: 'model_inferred',
    });
  });

  it('keeps the newest backup before the cutoff and handles the exact cutoff inclusively', () => {
    const backups = [
      '2025-01-05T20:00:00Z',
      '2025-01-06T23:59:59Z',
      '2025-01-07T00:00:00Z',
      '2025-01-08T00:00:00Z',
    ];
    const report = comparePgBackRestRetentionModeTransition({
      before: snapshot([policy('main', 'repo1', 'full-count', '4', 1)], backups),
      after: snapshot([policy('main', 'repo1', 'time', '3', 2, 'day')], backups),
      requiredHorizonHours: 72,
    });
    expect(report.transitions[0]?.after.retainedBackupTimestamps).toEqual(backups.slice(1));
    expect(report.transitions[0]?.after.status).toBe('covered');
  });

  it('assesses repositories independently and does not borrow their backup history', () => {
    const report = comparePgBackRestRetentionModeTransition({
      before: scopedSnapshot(
        [
          policy('main', 'repo1', 'full-count', '2', 1),
          policy('main', 'repo2', 'full-count', '2', 2),
        ],
        [
          {
            stanza: 'main',
            repository: 'repo1',
            fullBackupTimestamps: ['2025-01-01T00:00:00Z', '2025-01-09T00:00:00Z'],
          },
          { stanza: 'main', repository: 'repo2', fullBackupTimestamps: ['2025-01-09T00:00:00Z'] },
        ],
      ),
      after: scopedSnapshot(
        [
          policy('main', 'repo1', 'time', '1', 3, 'week'),
          policy('main', 'repo2', 'time', '1', 4, 'day'),
        ],
        [
          {
            stanza: 'main',
            repository: 'repo1',
            fullBackupTimestamps: ['2025-01-01T00:00:00Z', '2025-01-09T00:00:00Z'],
          },
          { stanza: 'main', repository: 'repo2', fullBackupTimestamps: ['2025-01-09T00:00:00Z'] },
        ],
      ),
      requiredHorizonHours: 48,
    });
    expect(report.transitions.map(({ after }) => [after.repository, after.status])).toEqual([
      ['repo1', 'covered'],
      ['repo2', 'unknown'],
    ]);
  });

  it('returns unknown when supplied history cannot establish the required horizon', () => {
    const report = comparePgBackRestRetentionModeTransition({
      before: snapshot([policy('main', 'repo1', 'full-count', '2', 1)], ['2025-01-09T00:00:00Z']),
      after: snapshot([policy('main', 'repo1', 'time', '1', 2, 'day')], ['2025-01-09T00:00:00Z']),
      requiredHorizonHours: 72,
    });
    expect(report.transitions[0]?.before).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['incomplete-history'],
    });
    expect(report.transitions[0]?.after.status).toBe('unknown');
  });

  it('marks duplicate mode declarations as ambiguous and reports all source coordinates', () => {
    const report = comparePgBackRestRetentionModeTransition({
      before: snapshot(
        [policy('main', 'repo1', 'full-count', '2', 1)],
        ['2025-01-01T00:00:00Z', '2025-01-09T00:00:00Z'],
      ),
      after: snapshot(
        [
          policy('main', 'repo1', 'time', '1', 4, 'week'),
          policy('main', 'repo1', 'time', '2', 9, 'week'),
        ],
        ['2025-01-01T00:00:00Z', '2025-01-09T00:00:00Z'],
      ),
      requiredHorizonHours: 48,
    });
    expect(report.transitions[0]?.after).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['ambiguous-policy'],
      sources: [source(4), source(9)],
    });
  });

  it('rejects different evaluation instants and caps evidence at model_inferred', () => {
    const after = {
      ...snapshot([policy('main', 'repo1', 'time', '3', 2, 'day')], ['2025-01-01T00:00:00Z']),
      evaluatedAt: '2025-01-11T00:00:00Z',
    };
    expect(() =>
      comparePgBackRestRetentionModeTransition({
        before: snapshot([policy('main', 'repo1', 'full-count', '2', 1)], ['2025-01-01T00:00:00Z']),
        after,
        requiredHorizonHours: 24,
      }),
    ).toThrow(/^invalid normalized input$/);
    const report = comparePgBackRestRetentionModeTransition({
      before: snapshot(
        [policy('main', 'repo1', 'full-count', '2', 1)],
        ['2025-01-01T00:00:00Z', '2025-01-09T00:00:00Z'],
      ),
      after: snapshot(
        [policy('main', 'repo1', 'time', '3', 2, 'day')],
        ['2025-01-01T00:00:00Z', '2025-01-09T00:00:00Z'],
      ),
      requiredHorizonHours: 24,
    });
    expect(report.evidenceLevel).toBe('model_inferred');
    expect(report.transitions[0]?.before.evidenceLevel).toBe('model_inferred');
  });
});
