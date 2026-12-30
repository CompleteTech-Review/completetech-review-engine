import { describe, expect, it } from 'vitest';
import {
  BACKUP_SCHEDULE_REVIEW_VERSION,
  reviewBackupSchedules,
  type BackupScheduleReviewInput,
  type RecoveryRequirement,
  type VeleroScheduleObservation,
} from '../src/backup-schedule-review.js';

const requireTargets = (...targetIds: string[]): RecoveryRequirement[] =>
  targetIds.map((targetId) => ({ targetId }));

const schedule = (
  namespace: string,
  name: string,
  paused: boolean | 'unknown',
  targetIds: readonly string[] | 'unknown',
): VeleroScheduleObservation => ({
  namespace,
  name,
  paused,
  targets: targetIds === 'unknown' ? { kind: 'unknown' } : { kind: 'explicit', targetIds },
});

const run = (input: BackupScheduleReviewInput) => reviewBackupSchedules(input);

describe('reviewBackupSchedules', () => {
  it('separates active, paused-only, and absent targets when inventory is complete', () => {
    const report = run({
      inventoryComplete: true,
      requiredTargets: requireTargets('db-primary', 'db-analytics', 'db-audit'),
      schedules: [
        schedule('velero', 'daily-primary', false, ['db-primary']),
        schedule('velero', 'daily-analytics', true, ['db-analytics']),
      ],
    });

    expect(report.checkerVersion).toBe(BACKUP_SCHEDULE_REVIEW_VERSION);
    expect(report.agentId).toBe('recovery-guard');
    expect(report.evidenceLevel).toBe('model_inferred');
    expect(report.inventoryComplete).toBe(true);
    expect(report.conflicts).toEqual([]);
    expect(report.unknownMembershipSchedules).toEqual([]);
    expect(report.limitations.join(' ')).toMatch(/backup success/i);
    expect(report.limitations.join(' ')).toMatch(/recoverability/i);
    expect(report.limitations.join(' ')).toMatch(/RPO/i);

    const byId = new Map(report.targets.map((entry) => [entry.targetId, entry]));
    expect(byId.get('db-primary')).toMatchObject({
      status: 'active',
      activeSchedules: [{ namespace: 'velero', name: 'daily-primary', id: 'velero/daily-primary' }],
      pausedSchedules: [],
      uncertaintyReasons: [],
      evidenceLevel: 'model_inferred',
    });
    expect(byId.get('db-analytics')).toMatchObject({
      status: 'paused-only',
      activeSchedules: [],
      pausedSchedules: [
        { namespace: 'velero', name: 'daily-analytics', id: 'velero/daily-analytics' },
      ],
      uncertaintyReasons: [],
      evidenceLevel: 'model_inferred',
    });
    expect(byId.get('db-audit')).toMatchObject({
      status: 'absent',
      activeSchedules: [],
      pausedSchedules: [],
      uncertaintyReasons: [],
      evidenceLevel: 'model_inferred',
    });
  });

  it('handles overlapping schedules covering the same target', () => {
    const report = run({
      inventoryComplete: true,
      requiredTargets: requireTargets('db-primary', 'db-secondary'),
      schedules: [
        schedule('velero', 'hourly-primary', false, ['db-primary']),
        schedule('velero', 'daily-all', true, ['db-primary', 'db-secondary']),
        schedule('velero', 'weekly-primary', false, ['db-primary']),
      ],
    });

    const byId = new Map(report.targets.map((entry) => [entry.targetId, entry]));
    expect(byId.get('db-primary')).toMatchObject({
      status: 'active',
      activeSchedules: [
        { namespace: 'velero', name: 'hourly-primary', id: 'velero/hourly-primary' },
        { namespace: 'velero', name: 'weekly-primary', id: 'velero/weekly-primary' },
      ],
      pausedSchedules: [{ namespace: 'velero', name: 'daily-all', id: 'velero/daily-all' }],
      uncertaintyReasons: [],
      evidenceLevel: 'model_inferred',
    });
    expect(byId.get('db-secondary')).toMatchObject({
      status: 'paused-only',
      activeSchedules: [],
      pausedSchedules: [{ namespace: 'velero', name: 'daily-all', id: 'velero/daily-all' }],
      uncertaintyReasons: [],
      evidenceLevel: 'model_inferred',
    });
  });

  it('distinguishes schedules with the same name in different namespaces', () => {
    const report = run({
      inventoryComplete: true,
      requiredTargets: requireTargets('prod-db', 'staging-db'),
      schedules: [
        schedule('velero-prod', 'daily', false, ['prod-db']),
        schedule('velero-staging', 'daily', true, ['staging-db']),
      ],
    });

    expect(report.conflicts).toEqual([]);
    const byId = new Map(report.targets.map((entry) => [entry.targetId, entry]));
    expect(byId.get('prod-db')?.status).toBe('active');
    expect(byId.get('prod-db')?.activeSchedules.map((s) => s.id)).toEqual(['velero-prod/daily']);
    expect(byId.get('staging-db')?.status).toBe('paused-only');
    expect(byId.get('staging-db')?.pausedSchedules.map((s) => s.id)).toEqual([
      'velero-staging/daily',
    ]);
  });

  it('requires complete inventory for absence and paused-only classification', () => {
    const report = run({
      inventoryComplete: false,
      requiredTargets: requireTargets('db-active', 'db-paused', 'db-unseen'),
      schedules: [
        schedule('velero', 'active-sched', false, ['db-active']),
        schedule('velero', 'paused-sched', true, ['db-paused']),
      ],
    });

    const byId = new Map(report.targets.map((entry) => [entry.targetId, entry]));
    expect(byId.get('db-active')).toMatchObject({
      status: 'active',
      uncertaintyReasons: [],
    });
    expect(byId.get('db-paused')).toMatchObject({
      status: 'unknown',
      pausedSchedules: [{ id: 'velero/paused-sched', namespace: 'velero', name: 'paused-sched' }],
      uncertaintyReasons: ['incomplete-inventory'],
    });
    expect(byId.get('db-unseen')).toMatchObject({
      status: 'unknown',
      activeSchedules: [],
      pausedSchedules: [],
      uncertaintyReasons: ['incomplete-inventory'],
    });
  });

  it('preserves uncertainty when a schedule has unknown target membership', () => {
    const report = run({
      inventoryComplete: true,
      requiredTargets: requireTargets('db-covered', 'db-paused', 'db-missing'),
      schedules: [
        schedule('velero', 'active-explicit', false, ['db-covered']),
        schedule('velero', 'paused-explicit', true, ['db-paused']),
        schedule('velero', 'dynamic-selector', false, 'unknown'),
      ],
    });

    expect(report.unknownMembershipSchedules).toEqual([
      { namespace: 'velero', name: 'dynamic-selector', id: 'velero/dynamic-selector' },
    ]);
    const byId = new Map(report.targets.map((entry) => [entry.targetId, entry]));
    expect(byId.get('db-covered')?.status).toBe('active');
    expect(byId.get('db-paused')).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['unknown-target-membership'],
      pausedSchedules: [{ id: 'velero/paused-explicit' }],
      unknownSchedules: [{ id: 'velero/dynamic-selector' }],
    });
    expect(byId.get('db-missing')).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['unknown-target-membership'],
      unknownSchedules: [{ id: 'velero/dynamic-selector' }],
    });
  });

  it('preserves uncertainty when paused status is unknown', () => {
    const report = run({
      inventoryComplete: true,
      requiredTargets: requireTargets('db-primary'),
      schedules: [schedule('velero', 'unclear-pause', 'unknown', ['db-primary'])],
    });

    expect(report.targets[0]).toMatchObject({
      targetId: 'db-primary',
      status: 'unknown',
      unknownSchedules: [
        { namespace: 'velero', name: 'unclear-pause', id: 'velero/unclear-pause' },
      ],
      uncertaintyReasons: ['unknown-paused-status'],
      evidenceLevel: 'model_inferred',
    });
  });

  it('reports conflicting observations for the same namespace and name without picking a winner', () => {
    const report = run({
      inventoryComplete: true,
      requiredTargets: requireTargets('db-primary', 'db-other', 'db-unrelated'),
      schedules: [
        schedule('velero', 'daily', false, ['db-primary']),
        schedule('velero', 'daily', true, ['db-primary', 'db-other']),
      ],
    });

    expect(report.conflicts).toEqual([
      {
        id: 'velero/daily',
        namespace: 'velero',
        name: 'daily',
        reasons: ['paused-mismatch', 'targets-mismatch'],
        evidenceLevel: 'model_inferred',
      },
    ]);
    const byId = new Map(report.targets.map((entry) => [entry.targetId, entry]));
    expect(byId.get('db-primary')).toMatchObject({
      status: 'unknown',
      activeSchedules: [],
      pausedSchedules: [],
      conflictingSchedules: [{ id: 'velero/daily' }],
      uncertaintyReasons: ['conflicting-schedule-identity'],
    });
    expect(byId.get('db-other')).toMatchObject({
      status: 'unknown',
      conflictingSchedules: [{ id: 'velero/daily' }],
      uncertaintyReasons: ['conflicting-schedule-identity'],
    });
    expect(byId.get('db-unrelated')).toMatchObject({
      status: 'absent',
      conflictingSchedules: [],
      uncertaintyReasons: [],
    });
  });

  it('deduplicates identical observations of the same schedule identity', () => {
    const report = run({
      inventoryComplete: true,
      requiredTargets: requireTargets('db-primary'),
      schedules: [
        schedule('velero', 'daily', false, ['db-b', 'db-primary']),
        schedule('velero', 'daily', false, ['db-primary', 'db-b']),
      ],
    });

    expect(report.conflicts).toEqual([]);
    expect(report.targets[0]).toMatchObject({
      targetId: 'db-primary',
      status: 'active',
      activeSchedules: [{ id: 'velero/daily', namespace: 'velero', name: 'daily' }],
    });
  });

  it('tracks paused and resumed schedules across snapshots', () => {
    const pausedReport = run({
      inventoryComplete: true,
      requiredTargets: requireTargets('db-primary'),
      schedules: [schedule('velero', 'daily', true, ['db-primary'])],
    });
    const resumedReport = run({
      inventoryComplete: true,
      requiredTargets: requireTargets('db-primary'),
      schedules: [schedule('velero', 'daily', false, ['db-primary'])],
    });

    expect(pausedReport.targets[0]?.status).toBe('paused-only');
    expect(resumedReport.targets[0]?.status).toBe('active');
    expect(pausedReport.evidenceLevel).toBe('model_inferred');
    expect(resumedReport.evidenceLevel).toBe('model_inferred');
  });

  it('never infers required targets from observed schedules', () => {
    const report = run({
      inventoryComplete: true,
      requiredTargets: [],
      schedules: [schedule('velero', 'daily', false, ['db-primary'])],
    });

    expect(report.targets).toEqual([]);
    expect(report.evidenceLevel).toBe('model_inferred');
  });

  it('rejects malformed, duplicate-required, oversized, or secret-bearing inputs without echoing values', () => {
    const secret = 'aws_secret_access_key=supersecret';
    expect(() =>
      run({
        inventoryComplete: true,
        requiredTargets: requireTargets(secret),
        schedules: [],
      }),
    ).toThrow(/^invalid normalized input$/);

    expect(() =>
      run({
        inventoryComplete: true,
        requiredTargets: requireTargets('db-primary', 'db-primary'),
        schedules: [],
      }),
    ).toThrow(/^invalid normalized input$/);

    expect(() =>
      run({
        inventoryComplete: 'yes' as unknown as boolean,
        requiredTargets: [],
        schedules: [],
      }),
    ).toThrow(/^invalid normalized input$/);

    expect(() =>
      run({
        inventoryComplete: true,
        requiredTargets: Array.from({ length: 1001 }, (_, i) => ({ targetId: `t-${i}` })),
        schedules: [],
      }),
    ).toThrow(/^invalid normalized input$/);

    expect(() =>
      run({
        inventoryComplete: true,
        requiredTargets: new Array<RecoveryRequirement>(1),
        schedules: [],
      }),
    ).toThrow(/^invalid normalized input$/);

    const extra = {
      inventoryComplete: true,
      requiredTargets: [{ targetId: 'db-primary', note: secret }],
      schedules: [{ ...schedule('velero', 'daily', false, ['db-primary']), token: secret }],
    } as unknown as BackupScheduleReviewInput;
    const output = JSON.stringify(run(extra));
    expect(output).not.toContain(secret);
  });

  it('is deterministic and does not mutate input', () => {
    const input: BackupScheduleReviewInput = {
      inventoryComplete: true,
      requiredTargets: requireTargets('z-db', 'a-db'),
      schedules: [
        schedule('velero-b', 'nightly', true, ['z-db']),
        schedule('velero-a', 'hourly', false, ['a-db']),
      ],
    };
    const snapshot = structuredClone(input);
    const first = run(input);
    const second = run(input);

    expect(first).toEqual(second);
    expect(input).toEqual(snapshot);
    expect(first.targets.map((entry) => entry.targetId)).toEqual(['a-db', 'z-db']);
  });
});
