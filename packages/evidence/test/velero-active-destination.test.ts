import { describe, expect, it } from 'vitest';
import { reviewVeleroActiveDestination } from '../src/velero-active-destination.js';

const schedule = (
  namespace: string,
  name: string,
  targetIds: string[] | 'unknown',
  options: { paused?: boolean | 'unknown'; storageLocationName?: string; revision?: string } = {},
) => ({
  namespace,
  name,
  revision: options.revision ?? 'rev-1',
  paused: options.paused ?? false,
  ...(options.storageLocationName === undefined
    ? {}
    : { storageLocationName: options.storageLocationName }),
  targets:
    targetIds === 'unknown'
      ? { kind: 'unknown' as const }
      : { kind: 'explicit' as const, targetIds },
});

const inventory = (
  locations: {
    namespace: string;
    name: string;
    defaultStatus: 'default' | 'not-default' | 'unknown';
  }[],
  complete = true,
) => ({ revision: 'rev-1', complete, locations });

const location = (
  namespace: string,
  name: string,
  defaultStatus: 'default' | 'not-default' | 'unknown' = 'not-default',
) => ({
  namespace,
  name,
  defaultStatus,
});

describe('reviewVeleroActiveDestination', () => {
  it('requires one schedule to be active and resolve to a destination', () => {
    const report = reviewVeleroActiveDestination({
      revision: 'rev-1',
      inventoryComplete: true,
      requiredTargets: [{ targetId: 'db' }],
      inventory: inventory([location('team-a', 'archive')]),
      schedules: [schedule('team-a', 'daily', ['db'], { storageLocationName: 'archive' })],
    });
    expect(report.targets[0]).toMatchObject({
      targetId: 'db',
      status: 'covered',
      schedules: [{ id: 'team-a/daily', storageStatus: 'observed', location: { name: 'archive' } }],
    });
    expect(report.evidenceLevel).toBe('model_inferred');
  });

  it('does not combine an active missing destination with a paused valid destination', () => {
    const report = reviewVeleroActiveDestination({
      revision: 'rev-1',
      inventoryComplete: true,
      requiredTargets: [{ targetId: 'db' }],
      inventory: inventory([location('team-a', 'archive')]),
      schedules: [
        schedule('team-a', 'daily-active', ['db'], { storageLocationName: 'gone' }),
        schedule('team-a', 'daily-paused', ['db'], {
          paused: true,
          storageLocationName: 'archive',
        }),
      ],
    });
    expect(report.targets[0]?.status).toBe('gap');
    expect(report.targets[0]?.schedules.map((entry) => [entry.id, entry.storageStatus])).toEqual([
      ['team-a/daily-active', 'missing'],
      ['team-a/daily-paused', 'observed'],
    ]);
    expect(report.targets[0]?.reasons).toContain('schedule-not-active');
    expect(report.targets[0]?.reasons).toContain('location-not-in-complete-inventory');
  });

  it('supports overlapping active schedules and resolves a unique default location', () => {
    const report = reviewVeleroActiveDestination({
      revision: 'rev-1',
      inventoryComplete: true,
      requiredTargets: [{ targetId: 'db' }],
      inventory: inventory([location('team-a', 'primary', 'default')]),
      schedules: [
        schedule('team-a', 'nightly', ['db']),
        schedule('team-a', 'hourly', ['db'], { storageLocationName: 'primary' }),
      ],
    });
    expect(report.targets[0]?.status).toBe('covered');
    expect(report.targets[0]?.schedules.map((entry) => entry.id)).toEqual([
      'team-a/hourly',
      'team-a/nightly',
    ]);
    expect(report.targets[0]?.schedules[1]).toMatchObject({
      storageStatus: 'observed',
      location: { name: 'primary' },
    });
  });

  it('keeps identical names in separate namespaces independent', () => {
    const report = reviewVeleroActiveDestination({
      revision: 'rev-1',
      inventoryComplete: true,
      requiredTargets: [{ targetId: 'db-a' }, { targetId: 'db-b' }],
      inventory: inventory([location('team-b', 'archive')]),
      schedules: [
        schedule('team-a', 'daily', ['db-a'], { storageLocationName: 'archive' }),
        schedule('team-b', 'daily', ['db-b'], { storageLocationName: 'archive' }),
      ],
    });
    expect(report.targets.map((entry) => entry.status)).toEqual(['gap', 'covered']);
    expect(report.targets[0]?.schedules[0]?.reasons).toContain(
      'location-not-in-complete-inventory',
    );
  });

  it('does not treat contradictory pause observations as active coverage', () => {
    const report = reviewVeleroActiveDestination({
      revision: 'rev-1',
      inventoryComplete: true,
      requiredTargets: [{ targetId: 'db' }],
      inventory: inventory([location('team-a', 'archive')]),
      schedules: [
        schedule('team-a', 'daily', ['db'], { storageLocationName: 'archive' }),
        schedule('team-a', 'daily', ['db'], { paused: true, storageLocationName: 'archive' }),
      ],
    });
    expect(report.targets[0]?.status).toBe('unknown');
    expect(report.targets[0]?.reasons).toContain('conflicting-schedule-identity');
    expect(report.targets[0]?.schedules[0]?.reasons).toContain('schedule-not-active');
  });

  it('distinguishes incomplete inventory and stale revisions from confirmed gaps', () => {
    const incomplete = reviewVeleroActiveDestination({
      revision: 'rev-1',
      inventoryComplete: true,
      requiredTargets: [{ targetId: 'db' }],
      inventory: inventory([], false),
      schedules: [schedule('team-a', 'daily', ['db'], { storageLocationName: 'archive' })],
    });
    const stale = reviewVeleroActiveDestination({
      revision: 'rev-1',
      inventoryComplete: true,
      requiredTargets: [{ targetId: 'db' }],
      inventory: inventory([location('team-a', 'archive')]),
      schedules: [
        schedule('team-a', 'daily', ['db'], { storageLocationName: 'archive', revision: 'rev-2' }),
      ],
    });
    expect(incomplete.targets[0]).toMatchObject({
      status: 'unknown',
      reasons: ['incomplete-inventory'],
    });
    expect(stale.targets[0]?.status).toBe('unknown');
    expect(stale.targets[0]?.reasons).toContain('revision-mismatch');
  });

  it('sorts deterministically without mutating input', () => {
    const input = {
      revision: 'rev-1',
      inventoryComplete: true,
      requiredTargets: [{ targetId: 'z-db' }, { targetId: 'a-db' }],
      inventory: inventory([location('team-a', 'archive')]),
      schedules: [
        schedule('team-a', 'z-schedule', ['z-db'], { storageLocationName: 'archive' }),
        schedule('team-a', 'a-schedule', ['a-db'], { storageLocationName: 'archive' }),
      ],
    };
    const before = structuredClone(input);
    expect(reviewVeleroActiveDestination(input)).toEqual(reviewVeleroActiveDestination(input));
    expect(input).toEqual(before);
    expect(reviewVeleroActiveDestination(input).targets.map((entry) => entry.targetId)).toEqual([
      'a-db',
      'z-db',
    ]);
  });
});
