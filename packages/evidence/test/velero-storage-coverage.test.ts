import { describe, expect, it } from 'vitest';
import { reviewVeleroStorageCoverage } from '../src/velero-storage-coverage.js';

const location = (
  namespace: string,
  name: string,
  defaultStatus: 'default' | 'not-default' | 'unknown' = 'not-default',
) => ({
  namespace,
  name,
  defaultStatus,
});

const schedule = (
  namespace: string,
  name: string,
  storageLocationName: string | undefined,
  paused = false,
  revision = 'rev-1',
) => ({
  namespace,
  name,
  paused,
  revision,
  ...(storageLocationName ? { storageLocationName } : {}),
});

describe('reviewVeleroStorageCoverage', () => {
  it('matches explicit locations within the schedule namespace and preserves paused status', () => {
    const report = reviewVeleroStorageCoverage({
      revision: 'rev-1',
      inventory: {
        revision: 'rev-1',
        complete: true,
        locations: [location('team-a', 'archive'), location('team-b', 'archive')],
      },
      schedules: [schedule('team-a', 'daily', 'archive', true)],
    });
    expect(report.assessments).toMatchObject([
      {
        schedule: { namespace: 'team-a', name: 'daily' },
        status: 'observed',
        paused: true,
        location: { namespace: 'team-a', name: 'archive' },
      },
    ]);
    expect(report.evidenceLevel).toBe('model_inferred');
  });

  it('marks an absent explicit reference only when its matching revision inventory is complete', () => {
    const report = reviewVeleroStorageCoverage({
      revision: 'rev-1',
      inventory: { revision: 'rev-1', complete: true, locations: [] },
      schedules: [schedule('team-a', 'daily', 'archive')],
    });
    expect(report.assessments[0]).toMatchObject({
      status: 'missing',
      reason: 'location-not-in-complete-inventory',
    });
  });

  it('keeps missing inventory and revision mismatches unknown', () => {
    const missing = reviewVeleroStorageCoverage({
      revision: 'rev-1',
      schedules: [schedule('team-a', 'daily', 'archive')],
    });
    const mismatch = reviewVeleroStorageCoverage({
      revision: 'rev-1',
      inventory: { revision: 'rev-2', complete: true, locations: [] },
      schedules: [schedule('team-a', 'daily', 'archive')],
    });
    expect(missing.assessments[0]).toMatchObject({
      status: 'unknown',
      reason: 'inventory-unavailable',
    });
    expect(mismatch.assessments[0]).toMatchObject({
      status: 'unknown',
      reason: 'revision-mismatch',
    });
  });

  it('resolves an omitted reference only from one unambiguous default and otherwise leaves it unresolved', () => {
    const oneDefault = reviewVeleroStorageCoverage({
      revision: 'rev-1',
      inventory: {
        revision: 'rev-1',
        complete: true,
        locations: [location('team-a', 'archive', 'default')],
      },
      schedules: [schedule('team-a', 'daily', undefined)],
    });
    const conflicting = reviewVeleroStorageCoverage({
      revision: 'rev-1',
      inventory: {
        revision: 'rev-1',
        complete: true,
        locations: [location('team-a', 'one', 'default'), location('team-a', 'two', 'default')],
      },
      schedules: [schedule('team-a', 'daily', undefined)],
    });
    expect(oneDefault.assessments[0]).toMatchObject({
      status: 'observed',
      location: { name: 'archive' },
    });
    expect(conflicting.assessments[0]).toMatchObject({
      status: 'unresolved',
      reason: 'ambiguous-default',
    });
  });

  it('does not let defaults or same-named schedules cross namespaces', () => {
    const report = reviewVeleroStorageCoverage({
      revision: 'rev-1',
      inventory: {
        revision: 'rev-1',
        complete: true,
        locations: [location('team-b', 'archive', 'default')],
      },
      schedules: [schedule('team-a', 'daily', undefined), schedule('team-b', 'daily', 'archive')],
    });
    expect(report.assessments.map((entry) => entry.status)).toEqual(['unresolved', 'observed']);
    expect(report.assessments.map((entry) => entry.schedule.id)).toEqual([
      'team-a/daily',
      'team-b/daily',
    ]);
  });
});
