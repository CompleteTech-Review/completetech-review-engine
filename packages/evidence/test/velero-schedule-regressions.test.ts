import { describe, expect, it } from 'vitest';
import {
  reviewVeleroScheduleRegressions,
  type VeleroScheduleInventory,
  type VeleroScheduleObservation,
} from '../src/velero-schedule-regressions.js';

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

const inventory = (
  schedules: readonly VeleroScheduleObservation[],
  inventoryComplete = true,
): VeleroScheduleInventory => ({ inventoryComplete, schedules });

const run = (baseline: VeleroScheduleInventory, current: VeleroScheduleInventory) =>
  reviewVeleroScheduleRegressions({
    requiredTargets: [{ targetId: 'db-main' }, { targetId: 'db-other' }],
    baseline,
    current,
  });

describe('reviewVeleroScheduleRegressions', () => {
  it('does not report a false loss when one of two active schedules is paused', () => {
    const report = run(
      inventory([
        schedule('velero-a', 'daily', false, ['db-main']),
        schedule('velero-b', 'hourly', false, ['db-main']),
      ]),
      inventory([
        schedule('velero-a', 'daily', true, ['db-main']),
        schedule('velero-b', 'hourly', false, ['db-main']),
      ]),
    );

    expect(report.regressions).toEqual([]);
  });

  it('keeps coverage when a different schedule replaces the baseline schedule', () => {
    const report = run(
      inventory([schedule('velero-old', 'daily', false, ['db-main'])]),
      inventory([schedule('velero-new', 'replacement', false, ['db-main'])]),
    );

    expect(report.regressions).toEqual([]);
  });

  it('reports paused-only and absent current outcomes with baseline identities', () => {
    const report = run(
      inventory([
        schedule('velero-a', 'daily', false, ['db-main']),
        schedule('velero-b', 'daily', false, ['db-other']),
      ]),
      inventory([schedule('velero-a', 'daily', true, ['db-main'])]),
    );

    expect(report.regressions).toMatchObject([
      {
        targetId: 'db-main',
        outcome: 'paused-only',
        baselineActiveSchedules: [{ id: 'velero-a/daily' }],
        currentPausedSchedules: [{ id: 'velero-a/daily' }],
        evidenceLevel: 'model_inferred',
      },
      {
        targetId: 'db-other',
        outcome: 'absent',
        baselineActiveSchedules: [{ id: 'velero-b/daily' }],
      },
    ]);
  });

  it('keeps incomplete discovery unknown and identifies same names in separate namespaces', () => {
    const report = run(
      inventory([
        schedule('prod', 'daily', false, ['db-main']),
        schedule('staging', 'daily', false, ['db-other']),
      ]),
      inventory([schedule('prod', 'daily', true, ['db-main'])], false),
    );

    expect(report.regressions).toMatchObject([
      {
        targetId: 'db-main',
        outcome: 'unknown',
        baselineActiveSchedules: [{ namespace: 'prod', name: 'daily', id: 'prod/daily' }],
        currentPausedSchedules: [{ namespace: 'prod', name: 'daily', id: 'prod/daily' }],
        uncertaintyReasons: ['incomplete-inventory'],
      },
      {
        targetId: 'db-other',
        outcome: 'unknown',
        baselineActiveSchedules: [{ namespace: 'staging', name: 'daily', id: 'staging/daily' }],
        uncertaintyReasons: ['incomplete-inventory'],
      },
    ]);
  });

  it('does not call an already paused baseline a regression', () => {
    const report = run(inventory([schedule('velero', 'daily', true, ['db-main'])]), inventory([]));

    expect(report.regressions).toEqual([]);
  });

  it('marks uncertain schedule membership unknown and preserves the contributing identity', () => {
    const report = run(
      inventory([schedule('velero', 'daily', false, ['db-main'])]),
      inventory([schedule('velero', 'dynamic', false, 'unknown')]),
    );

    expect(report.regressions[0]).toMatchObject({
      targetId: 'db-main',
      outcome: 'unknown',
      baselineActiveSchedules: [{ id: 'velero/daily' }],
      currentUnknownSchedules: [{ id: 'velero/dynamic' }],
      uncertaintyReasons: ['unknown-target-membership'],
    });
    expect(report.evidenceLevel).toBe('model_inferred');
  });
});
