import { describe, expect, it } from 'vitest';
import {
  VELERO_SCHEDULE_DELETION_COUPLING_VERSION,
  reviewVeleroScheduleDeletionCoupling,
  type VeleroBackupObservation,
  type VeleroDeletionScheduleObservation,
  type VeleroScheduleIdentity,
} from '../src/velero-schedule-deletion-coupling.js';

const schedId = (namespace: string, name: string, uid: string): VeleroScheduleIdentity => ({
  namespace,
  name,
  uid,
});

const schedule = (
  namespace: string,
  name: string,
  uid: string,
  options: Partial<VeleroDeletionScheduleObservation> = {},
): VeleroDeletionScheduleObservation => ({
  namespace,
  name,
  uid,
  paused: false,
  futureBackupOwnership: 'independent',
  targets: { kind: 'explicit', targetIds: ['db'] },
  ...options,
});

const backup = (
  namespace: string,
  name: string,
  uid: string,
  options: Partial<VeleroBackupObservation> = {},
): VeleroBackupObservation => ({
  namespace,
  name,
  uid,
  ownerSchedule: null,
  targets: { kind: 'explicit', targetIds: ['db'] },
  ...options,
});

describe('reviewVeleroScheduleDeletionCoupling', () => {
  it('reports when all previously independent backup candidates would be owner-deleted', () => {
    const oldDaily = schedId('velero', 'daily', 'sched-uid-1');
    const report = reviewVeleroScheduleDeletionCoupling({
      requiredTargets: [{ targetId: 'db' }],
      scenario: { kind: 'remove', schedules: [oldDaily] },
      baseline: {
        inventoryComplete: true,
        schedules: [
          schedule('velero', 'daily', 'sched-uid-1', { futureBackupOwnership: 'independent' }),
        ],
        backups: [backup('velero', 'b-1', 'backup-uid-1', { ownerSchedule: null })],
      },
      current: {
        inventoryComplete: true,
        schedules: [schedule('velero', 'daily', 'sched-uid-1', { futureBackupOwnership: 'owned' })],
        backups: [backup('velero', 'b-2', 'backup-uid-2', { ownerSchedule: oldDaily })],
      },
    });

    expect(report.checkerVersion).toBe(VELERO_SCHEDULE_DELETION_COUPLING_VERSION);
    expect(report.evidenceLevel).toBe('model_inferred');
    expect(report.targets).toHaveLength(1);
    expect(report.targets[0]).toMatchObject({
      targetId: 'db',
      status: 'all-candidates-owner-deleted',
      allPreviousIndependentCandidatesOwnerDeleted: true,
      existingBackupOwnershipChanged: true,
      futureBackupOwnershipChanged: true,
      ownerDeletedBackups: [{ namespace: 'velero', name: 'b-2', uid: 'backup-uid-2' }],
      independentBackups: [],
      survivingScheduleOwnedBackups: [],
      uncertaintyReasons: [],
      evidenceLevel: 'model_inferred',
    });
  });

  it('does not flag all-candidates-owner-deleted when an independent survivor exists', () => {
    const oldDaily = schedId('velero', 'daily', 'sched-uid-1');
    const report = reviewVeleroScheduleDeletionCoupling({
      requiredTargets: [{ targetId: 'db' }],
      scenario: { kind: 'remove', schedules: [oldDaily] },
      baseline: {
        inventoryComplete: true,
        schedules: [schedule('velero', 'daily', 'sched-uid-1')],
        backups: [backup('velero', 'b-1', 'backup-uid-1', { ownerSchedule: null })],
      },
      current: {
        inventoryComplete: true,
        schedules: [schedule('velero', 'daily', 'sched-uid-1', { futureBackupOwnership: 'owned' })],
        backups: [
          backup('velero', 'b-1', 'backup-uid-1', { ownerSchedule: null }),
          backup('velero', 'b-2', 'backup-uid-2', { ownerSchedule: oldDaily }),
        ],
      },
    });

    expect(report.targets[0]).toMatchObject({
      status: 'independent-survivor-present',
      allPreviousIndependentCandidatesOwnerDeleted: false,
      existingBackupOwnershipChanged: false,
      futureBackupOwnershipChanged: true,
      independentBackups: [{ namespace: 'velero', name: 'b-1', uid: 'backup-uid-1' }],
      ownerDeletedBackups: [{ namespace: 'velero', name: 'b-2', uid: 'backup-uid-2' }],
      evidenceLevel: 'model_inferred',
    });
  });

  it('distinguishes existing backup ownership from settings that apply only to future backups', () => {
    const daily = schedId('velero', 'daily', 'sched-uid-1');

    // Setting futureBackupOwnership back to 'independent' does not free an existing owned backup.
    const existingStillOwned = reviewVeleroScheduleDeletionCoupling({
      requiredTargets: [{ targetId: 'db' }],
      scenario: { kind: 'remove', schedules: [daily] },
      baseline: {
        inventoryComplete: true,
        schedules: [schedule('velero', 'daily', 'sched-uid-1', { futureBackupOwnership: 'owned' })],
        backups: [backup('velero', 'b-0', 'backup-uid-0', { ownerSchedule: null })],
      },
      current: {
        inventoryComplete: true,
        schedules: [
          schedule('velero', 'daily', 'sched-uid-1', { futureBackupOwnership: 'independent' }),
        ],
        backups: [backup('velero', 'b-1', 'backup-uid-1', { ownerSchedule: daily })],
      },
    });
    expect(existingStillOwned.targets[0]).toMatchObject({
      status: 'all-candidates-owner-deleted',
      allPreviousIndependentCandidatesOwnerDeleted: true,
      existingBackupOwnershipChanged: true,
      futureBackupOwnershipChanged: false,
    });

    // Changing futureBackupOwnership to 'owned' does not make existing independent backups owned.
    const futureOnly = reviewVeleroScheduleDeletionCoupling({
      requiredTargets: [{ targetId: 'db' }],
      scenario: { kind: 'remove', schedules: [daily] },
      baseline: {
        inventoryComplete: true,
        schedules: [
          schedule('velero', 'daily', 'sched-uid-1', { futureBackupOwnership: 'independent' }),
        ],
        backups: [backup('velero', 'b-0', 'backup-uid-0', { ownerSchedule: null })],
      },
      current: {
        inventoryComplete: true,
        schedules: [schedule('velero', 'daily', 'sched-uid-1', { futureBackupOwnership: 'owned' })],
        backups: [backup('velero', 'b-0', 'backup-uid-0', { ownerSchedule: null })],
      },
    });
    expect(futureOnly.targets[0]).toMatchObject({
      status: 'independent-survivor-present',
      allPreviousIndependentCandidatesOwnerDeleted: false,
      existingBackupOwnershipChanged: false,
      futureBackupOwnershipChanged: true,
      ownerDeletedBackups: [],
      independentBackups: [{ namespace: 'velero', name: 'b-0', uid: 'backup-uid-0' }],
    });

    // When there are no existing backups at all, only future-backup coupling is reported.
    const noExistingBackups = reviewVeleroScheduleDeletionCoupling({
      requiredTargets: [{ targetId: 'db' }],
      scenario: { kind: 'remove', schedules: [daily] },
      baseline: {
        inventoryComplete: true,
        schedules: [
          schedule('velero', 'daily', 'sched-uid-1', { futureBackupOwnership: 'independent' }),
        ],
        backups: [],
      },
      current: {
        inventoryComplete: true,
        schedules: [schedule('velero', 'daily', 'sched-uid-1', { futureBackupOwnership: 'owned' })],
        backups: [],
      },
    });
    expect(noExistingBackups.targets[0]).toMatchObject({
      status: 'future-backups-newly-coupled',
      allPreviousIndependentCandidatesOwnerDeleted: false,
      existingBackupOwnershipChanged: false,
      futureBackupOwnershipChanged: true,
    });
  });

  it('keeps recreated schedules with the same name and a new identity distinct', () => {
    const oldDaily = schedId('velero', 'daily', 'sched-uid-old');
    const newDaily = schedId('velero', 'daily', 'sched-uid-new');
    const report = reviewVeleroScheduleDeletionCoupling({
      requiredTargets: [{ targetId: 'db' }],
      scenario: { kind: 'replace', removed: [oldDaily], replacements: [newDaily] },
      baseline: {
        inventoryComplete: true,
        schedules: [schedule('velero', 'daily', 'sched-uid-old')],
        backups: [backup('velero', 'b-base', 'backup-uid-base', { ownerSchedule: null })],
      },
      current: {
        inventoryComplete: true,
        schedules: [
          schedule('velero', 'daily', 'sched-uid-new', { futureBackupOwnership: 'owned' }),
        ],
        backups: [
          backup('velero', 'b-old', 'backup-uid-old', { ownerSchedule: oldDaily }),
          backup('velero', 'b-new', 'backup-uid-new', { ownerSchedule: newDaily }),
        ],
      },
    });

    expect(report.targets[0]).toMatchObject({
      status: 'newly-coupled-to-schedule',
      allPreviousIndependentCandidatesOwnerDeleted: false,
      ownerDeletedBackups: [{ namespace: 'velero', name: 'b-old', uid: 'backup-uid-old' }],
      survivingScheduleOwnedBackups: [
        { namespace: 'velero', name: 'b-new', uid: 'backup-uid-new' },
      ],
      activeOwnedSchedules: [{ namespace: 'velero', name: 'daily', uid: 'sched-uid-new' }],
    });
  });

  it('tracks paused schedules separately from active future coverage while retaining owner deletion', () => {
    const pausedDaily = schedId('velero', 'daily', 'sched-uid-1');
    const report = reviewVeleroScheduleDeletionCoupling({
      requiredTargets: [{ targetId: 'db' }],
      scenario: { kind: 'remove', schedules: [pausedDaily] },
      baseline: {
        inventoryComplete: true,
        schedules: [
          schedule('velero', 'daily', 'sched-uid-1', {
            paused: false,
            futureBackupOwnership: 'independent',
          }),
        ],
        backups: [backup('velero', 'b-0', 'backup-uid-0', { ownerSchedule: null })],
      },
      current: {
        inventoryComplete: true,
        schedules: [
          schedule('velero', 'daily', 'sched-uid-1', {
            paused: true,
            futureBackupOwnership: 'owned',
          }),
        ],
        backups: [backup('velero', 'b-1', 'backup-uid-1', { ownerSchedule: pausedDaily })],
      },
    });

    expect(report.targets[0]).toMatchObject({
      status: 'all-candidates-owner-deleted',
      allPreviousIndependentCandidatesOwnerDeleted: true,
      pausedSchedules: [{ namespace: 'velero', name: 'daily', uid: 'sched-uid-1' }],
      activeOwnedSchedules: [],
      activeIndependentSchedules: [],
      ownerDeletedBackups: [{ namespace: 'velero', name: 'b-1', uid: 'backup-uid-1' }],
    });
  });

  it('keeps identical schedule names and uids in different namespaces separate', () => {
    const prodDaily = schedId('prod', 'daily', 'same-uid');
    const stageDaily = schedId('stage', 'daily', 'same-uid');
    const report = reviewVeleroScheduleDeletionCoupling({
      requiredTargets: [{ targetId: 'prod-db' }, { targetId: 'stage-db' }],
      scenario: { kind: 'remove', schedules: [prodDaily] },
      baseline: {
        inventoryComplete: true,
        schedules: [
          schedule('prod', 'daily', 'same-uid', {
            targets: { kind: 'explicit', targetIds: ['prod-db'] },
          }),
          schedule('stage', 'daily', 'same-uid', {
            targets: { kind: 'explicit', targetIds: ['stage-db'] },
          }),
        ],
        backups: [
          backup('prod', 'b-1', 'b-uid-1', {
            ownerSchedule: null,
            targets: { kind: 'explicit', targetIds: ['prod-db'] },
          }),
          backup('stage', 'b-1', 'b-uid-1', {
            ownerSchedule: null,
            targets: { kind: 'explicit', targetIds: ['stage-db'] },
          }),
        ],
      },
      current: {
        inventoryComplete: true,
        schedules: [
          schedule('prod', 'daily', 'same-uid', {
            futureBackupOwnership: 'owned',
            targets: { kind: 'explicit', targetIds: ['prod-db'] },
          }),
          schedule('stage', 'daily', 'same-uid', {
            futureBackupOwnership: 'owned',
            targets: { kind: 'explicit', targetIds: ['stage-db'] },
          }),
        ],
        backups: [
          backup('prod', 'b-2', 'b-uid-2', {
            ownerSchedule: prodDaily,
            targets: { kind: 'explicit', targetIds: ['prod-db'] },
          }),
          backup('stage', 'b-2', 'b-uid-2', {
            ownerSchedule: stageDaily,
            targets: { kind: 'explicit', targetIds: ['stage-db'] },
          }),
        ],
      },
    });

    const prod = report.targets.find((t) => t.targetId === 'prod-db');
    const stage = report.targets.find((t) => t.targetId === 'stage-db');
    expect(prod).toMatchObject({
      status: 'all-candidates-owner-deleted',
      allPreviousIndependentCandidatesOwnerDeleted: true,
      ownerDeletedBackups: [{ namespace: 'prod', name: 'b-2', uid: 'b-uid-2' }],
    });
    expect(stage).toMatchObject({
      status: 'newly-coupled-to-schedule',
      allPreviousIndependentCandidatesOwnerDeleted: false,
      ownerDeletedBackups: [],
      survivingScheduleOwnedBackups: [{ namespace: 'stage', name: 'b-2', uid: 'b-uid-2' }],
    });
  });

  it('deduplicates identical observations and leaves conflicting duplicates unresolved', () => {
    const daily = schedId('velero', 'daily', 'sched-uid-1');
    const deduped = reviewVeleroScheduleDeletionCoupling({
      requiredTargets: [{ targetId: 'db' }],
      scenario: { kind: 'remove', schedules: [daily] },
      baseline: {
        inventoryComplete: true,
        schedules: [schedule('velero', 'daily', 'sched-uid-1')],
        backups: [
          backup('velero', 'b-1', 'b-uid-1', { ownerSchedule: null }),
          backup('velero', 'b-1', 'b-uid-1', { ownerSchedule: null }),
        ],
      },
      current: {
        inventoryComplete: true,
        schedules: [
          schedule('velero', 'daily', 'sched-uid-1', { futureBackupOwnership: 'owned' }),
          schedule('velero', 'daily', 'sched-uid-1', { futureBackupOwnership: 'owned' }),
        ],
        backups: [
          backup('velero', 'b-2', 'b-uid-2', { ownerSchedule: daily }),
          backup('velero', 'b-2', 'b-uid-2', { ownerSchedule: daily }),
        ],
      },
    });
    expect(deduped.conflicts).toHaveLength(0);
    expect(deduped.targets[0]?.ownerDeletedBackups).toHaveLength(1);
    expect(deduped.targets[0]?.status).toBe('all-candidates-owner-deleted');

    const conflicted = reviewVeleroScheduleDeletionCoupling({
      requiredTargets: [{ targetId: 'db' }],
      scenario: { kind: 'remove', schedules: [daily] },
      baseline: {
        inventoryComplete: true,
        schedules: [schedule('velero', 'daily', 'sched-uid-1')],
        backups: [backup('velero', 'b-1', 'b-uid-1', { ownerSchedule: null })],
      },
      current: {
        inventoryComplete: true,
        schedules: [schedule('velero', 'daily', 'sched-uid-1', { futureBackupOwnership: 'owned' })],
        backups: [
          backup('velero', 'b-2', 'b-uid-2', { ownerSchedule: daily }),
          backup('velero', 'b-2', 'b-uid-2', { ownerSchedule: null }),
        ],
      },
    });
    expect(conflicted.conflicts).toEqual([
      expect.objectContaining({
        kind: 'backup',
        namespace: 'velero',
        name: 'b-2',
        uid: 'b-uid-2',
        reasons: ['owner-mismatch'],
        evidenceLevel: 'model_inferred',
      }),
    ]);
    expect(conflicted.targets[0]).toMatchObject({
      status: 'unresolved',
      allPreviousIndependentCandidatesOwnerDeleted: false,
      uncertaintyReasons: ['conflicting-backup-identity'],
    });
  });

  it('leaves unknown ownership and incomplete inventories unresolved', () => {
    const daily = schedId('velero', 'daily', 'sched-uid-1');

    const unknownBackupOwner = reviewVeleroScheduleDeletionCoupling({
      requiredTargets: [{ targetId: 'db' }],
      scenario: { kind: 'remove', schedules: [daily] },
      baseline: {
        inventoryComplete: true,
        schedules: [schedule('velero', 'daily', 'sched-uid-1')],
        backups: [backup('velero', 'b-1', 'b-uid-1', { ownerSchedule: null })],
      },
      current: {
        inventoryComplete: true,
        schedules: [schedule('velero', 'daily', 'sched-uid-1', { futureBackupOwnership: 'owned' })],
        backups: [backup('velero', 'b-2', 'b-uid-2', { ownerSchedule: 'unknown' })],
      },
    });
    expect(unknownBackupOwner.targets[0]).toMatchObject({
      status: 'unresolved',
      allPreviousIndependentCandidatesOwnerDeleted: false,
      uncertaintyReasons: ['unknown-backup-ownership'],
    });

    const unknownFutureOwner = reviewVeleroScheduleDeletionCoupling({
      requiredTargets: [{ targetId: 'db' }],
      scenario: { kind: 'remove', schedules: [daily] },
      baseline: {
        inventoryComplete: true,
        schedules: [schedule('velero', 'daily', 'sched-uid-1')],
        backups: [backup('velero', 'b-1', 'b-uid-1', { ownerSchedule: null })],
      },
      current: {
        inventoryComplete: true,
        schedules: [
          schedule('velero', 'daily', 'sched-uid-1', { futureBackupOwnership: 'unknown' }),
        ],
        backups: [backup('velero', 'b-2', 'b-uid-2', { ownerSchedule: daily })],
      },
    });
    expect(unknownFutureOwner.targets[0]).toMatchObject({
      status: 'unresolved',
      allPreviousIndependentCandidatesOwnerDeleted: false,
      uncertaintyReasons: ['unknown-future-ownership'],
    });

    const incomplete = reviewVeleroScheduleDeletionCoupling({
      requiredTargets: [{ targetId: 'db' }],
      scenario: { kind: 'remove', schedules: [daily] },
      baseline: {
        inventoryComplete: true,
        schedules: [schedule('velero', 'daily', 'sched-uid-1')],
        backups: [backup('velero', 'b-1', 'b-uid-1', { ownerSchedule: null })],
      },
      current: {
        inventoryComplete: false,
        schedules: [schedule('velero', 'daily', 'sched-uid-1', { futureBackupOwnership: 'owned' })],
        backups: [backup('velero', 'b-2', 'b-uid-2', { ownerSchedule: daily })],
      },
    });
    expect(incomplete.targets[0]).toMatchObject({
      status: 'unresolved',
      allPreviousIndependentCandidatesOwnerDeleted: false,
      uncertaintyReasons: ['incomplete-inventory'],
    });
  });

  it('leaves unknown target membership and unknown paused status unresolved', () => {
    const daily = schedId('velero', 'daily', 'sched-uid-1');
    const report = reviewVeleroScheduleDeletionCoupling({
      requiredTargets: [{ targetId: 'db' }],
      scenario: { kind: 'remove', schedules: [daily] },
      baseline: {
        inventoryComplete: true,
        schedules: [schedule('velero', 'daily', 'sched-uid-1')],
        backups: [backup('velero', 'b-1', 'b-uid-1', { ownerSchedule: null })],
      },
      current: {
        inventoryComplete: true,
        schedules: [
          schedule('velero', 'daily', 'sched-uid-1', {
            paused: 'unknown',
            futureBackupOwnership: 'owned',
          }),
        ],
        backups: [
          backup('velero', 'b-2', 'b-uid-2', {
            ownerSchedule: daily,
            targets: { kind: 'unknown' },
          }),
        ],
      },
    });

    expect(report.targets[0]).toMatchObject({
      status: 'unresolved',
      allPreviousIndependentCandidatesOwnerDeleted: false,
      uncertaintyReasons: ['unknown-paused-status', 'unknown-target-membership'],
    });
  });

  it('rejects malformed inputs with a generic error', () => {
    expect(() => reviewVeleroScheduleDeletionCoupling({} as never)).toThrowError(
      'invalid normalized input',
    );
    expect(() =>
      reviewVeleroScheduleDeletionCoupling({
        requiredTargets: [{ targetId: 'db' }, { targetId: 'db' }],
        scenario: { kind: 'remove', schedules: [] },
        baseline: { inventoryComplete: true, schedules: [], backups: [] },
        current: { inventoryComplete: true, schedules: [], backups: [] },
      }),
    ).toThrowError('invalid normalized input');
    expect(() =>
      reviewVeleroScheduleDeletionCoupling({
        requiredTargets: [{ targetId: 'db' }],
        scenario: { kind: 'delete-all' } as never,
        baseline: { inventoryComplete: true, schedules: [], backups: [] },
        current: { inventoryComplete: true, schedules: [], backups: [] },
      }),
    ).toThrowError('invalid normalized input');
  });
});
