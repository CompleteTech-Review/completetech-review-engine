import { describe, expect, it } from 'vitest';
import {
  BACKUP_RETENTION_REVIEW_VERSION,
  reviewBackupRetention,
  type BackupRetentionReviewInput,
  type PgBackRestRetentionDeclaration,
  type RecoveryRetentionRequirement,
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

const run = (input: BackupRetentionReviewInput) => reviewBackupRetention(input);

describe('reviewBackupRetention', () => {
  it('reports exact equality as sufficient and keeps output deterministic', () => {
    const input: BackupRetentionReviewInput = {
      inventoryComplete: true,
      requirements: [requirement('main', 'repo1', 'time', 7, 'day')],
      declarations: [declaration('main', 'repo1', 'time', '168', 12, 'hour')],
    };
    const report = run(input);
    expect(report.checkerVersion).toBe(BACKUP_RETENTION_REVIEW_VERSION);
    expect(report.agentId).toBe('recovery-guard');
    expect(report.evidenceLevel).toBe('model_inferred');
    expect(report.assessments[0]).toMatchObject({
      stanza: 'main',
      repository: 'repo1',
      kind: 'time',
      status: 'sufficient',
      declaredQuantity: 168,
      requiredQuantity: 168,
      unit: 'hour',
      sources: [{ file: 'conf/pgbackrest.conf', line: 12 }],
      evidenceLevel: 'model_inferred',
    });
    expect(run(input)).toEqual(report);
  });

  it('reports a declared full count shortfall with its source coordinate', () => {
    const report = run({
      inventoryComplete: true,
      requirements: [requirement('main', 'repo1', 'full-count', 4)],
      declarations: [declaration('main', 'repo1', 'full-count', '2', 8)],
    });
    expect(report.assessments[0]).toMatchObject({
      status: 'shortfall',
      declaredQuantity: 2,
      requiredQuantity: 4,
      sources: [{ file: 'conf/pgbackrest.conf', line: 8 }],
    });
  });

  it('scopes assessments independently by stanza and repository', () => {
    const report = run({
      inventoryComplete: true,
      requirements: [
        requirement('main', 'repo1', 'full-count', 2),
        requirement('main', 'repo2', 'full-count', 2),
        requirement('archive', 'repo1', 'full-count', 2),
      ],
      declarations: [
        declaration('main', 'repo1', 'full-count', '2', 3),
        declaration('main', 'repo2', 'full-count', '3', 4),
      ],
    });
    expect(
      report.assessments.map(({ stanza, repository, status }) => [stanza, repository, status]),
    ).toEqual([
      ['archive', 'repo1', 'unknown'],
      ['main', 'repo1', 'sufficient'],
      ['main', 'repo2', 'sufficient'],
    ]);
    expect(report.assessments[0]?.uncertaintyReasons).toEqual(['missing-declaration']);
  });

  it('keeps incomplete inventory unknown even when a declaration appears sufficient', () => {
    const report = run({
      inventoryComplete: false,
      requirements: [requirement('main', 'repo1', 'full-count', 2)],
      declarations: [declaration('main', 'repo1', 'full-count', '3', 5)],
    });
    expect(report.assessments[0]).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['incomplete-inventory'],
    });
  });

  it('does not compare full counts to time retention and marks uncertain time units unknown', () => {
    const report = run({
      inventoryComplete: true,
      requirements: [
        requirement('main', 'repo1', 'full-count', 2),
        requirement('main', 'repo1', 'time', 24, 'hour'),
      ],
      declarations: [
        declaration('main', 'repo1', 'time', '2', 2, 'day'),
        { ...declaration('main', 'repo1', 'time', '2', 3), unit: 'month' as 'hour' },
      ],
    });
    expect(report.assessments[0]?.status).toBe('unknown');
    expect(report.assessments[0]?.uncertaintyReasons).toContain('missing-declaration');
    expect(report.assessments[1]?.status).toBe('unknown');
    expect(report.assessments[1]?.uncertaintyReasons).toContain('uncertain-unit');
  });

  it('keeps conflicting declarations and malformed quantities unknown', () => {
    const report = run({
      inventoryComplete: true,
      requirements: [requirement('main', 'repo1', 'full-count', 2)],
      declarations: [
        declaration('main', 'repo1', 'full-count', '2', 5),
        declaration('main', 'repo1', 'full-count', '3', 6),
      ],
    });
    expect(report.assessments[0]).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['conflicting-declarations'],
      sources: [
        { file: 'conf/pgbackrest.conf', line: 5 },
        { file: 'conf/pgbackrest.conf', line: 6 },
      ],
    });

    const malformed = run({
      inventoryComplete: true,
      requirements: [requirement('main', 'repo1', 'full-count', 2)],
      declarations: [declaration('main', 'repo1', 'full-count', 'two', 9)],
    });
    expect(malformed.assessments[0]).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['uncertain-quantity'],
    });
  });

  it('keeps declarations without objectives unknown and rejects malformed requirements generically', () => {
    const report = run({
      inventoryComplete: true,
      requirements: [],
      declarations: [declaration('main', 'repo1', 'full-count', '4', 4)],
    });
    expect(report.assessments[0]).toMatchObject({
      stanza: 'main',
      repository: 'repo1',
      kind: 'full-count',
      status: 'unknown',
      declaredQuantity: 4,
      uncertaintyReasons: ['missing-objective'],
    });
    expect(report.assessments[0]).not.toHaveProperty('requiredQuantity');
    expect(JSON.stringify(report)).not.toContain('retention-full=4');
    expect(() =>
      run({
        inventoryComplete: true,
        requirements: [{ ...requirement('main', 'repo1', 'full-count', 2), quantity: 0 }],
        declarations: [],
      }),
    ).toThrow(/^invalid normalized input$/);
  });
});
