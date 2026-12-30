import { describe, expect, it } from 'vitest';
import { reviewVeleroStorageLocationDrift } from '../src/velero-storage-location-drift.js';

const source = { file: 'velero/schedule.yaml', line: 12 };
const location = (
  clusterId: string,
  namespace: string,
  name: string,
  defaultStatus: 'default' | 'not-default' | 'unknown' = 'not-default',
) => ({ clusterId, namespace, name, defaultStatus });
const schedule = (
  revision: string,
  name: string,
  storageLocationName?: string,
  clusterId = 'cluster-a',
  namespace = 'velero',
  line = 12,
) => ({
  clusterId,
  namespace,
  name,
  revision,
  source: { file: 'velero/schedule.yaml', line },
  ...(storageLocationName === undefined ? {} : { storageLocationName }),
});
const snapshot = (
  revision: string,
  schedules: ReturnType<typeof schedule>[],
  locations: ReturnType<typeof location>[],
  complete = true,
) => ({
  inventory: { revision, complete, locations },
  schedules,
});

describe('reviewVeleroStorageLocationDrift', () => {
  it('detects a switch between two observed destinations and carries both source coordinates', () => {
    const report = reviewVeleroStorageLocationDrift({
      fromRevision: 'rev-1',
      toRevision: 'rev-2',
      from: snapshot(
        'rev-1',
        [schedule('rev-1', 'daily', 'primary', 'cluster-a', 'velero', 12)],
        [location('cluster-a', 'velero', 'primary'), location('cluster-a', 'velero', 'archive')],
      ),
      to: snapshot(
        'rev-2',
        [schedule('rev-2', 'daily', 'archive', 'cluster-a', 'velero', 18)],
        [location('cluster-a', 'velero', 'primary'), location('cluster-a', 'velero', 'archive')],
      ),
    });

    expect(report.assessments).toMatchObject([
      {
        schedule: { clusterId: 'cluster-a', namespace: 'velero', name: 'daily' },
        status: 'changed',
        reason: 'explicit-destination-changed',
        from: {
          location: { clusterId: 'cluster-a', namespace: 'velero', name: 'primary' },
          source,
        },
        to: {
          location: { clusterId: 'cluster-a', namespace: 'velero', name: 'archive' },
          source: { ...source, line: 18 },
        },
      },
    ]);
  });

  it('recognizes a changed declaration whose effective location stayed the same', () => {
    const report = reviewVeleroStorageLocationDrift({
      fromRevision: 'rev-1',
      toRevision: 'rev-2',
      from: snapshot(
        'rev-1',
        [schedule('rev-1', 'daily', 'primary')],
        [location('cluster-a', 'velero', 'primary')],
      ),
      to: snapshot(
        'rev-2',
        [schedule('rev-2', 'daily')],
        [location('cluster-a', 'velero', 'primary', 'default')],
      ),
    });
    expect(report.assessments[0]).toMatchObject({
      status: 'unchanged',
      reason: 'declaration-changed-effective-location-unchanged',
      from: { location: { name: 'primary' } },
      to: { location: { name: 'primary' } },
    });
  });

  it('distinguishes a changed resolved default from an explicit destination change', () => {
    const report = reviewVeleroStorageLocationDrift({
      fromRevision: 'rev-1',
      toRevision: 'rev-2',
      from: snapshot(
        'rev-1',
        [schedule('rev-1', 'daily')],
        [location('cluster-a', 'velero', 'primary', 'default')],
      ),
      to: snapshot(
        'rev-2',
        [schedule('rev-2', 'daily')],
        [location('cluster-a', 'velero', 'archive', 'default')],
      ),
    });
    expect(report.assessments[0]).toMatchObject({
      status: 'changed',
      reason: 'resolved-default-changed',
    });
  });

  it('leaves ambiguous defaults, partial inventories, and duplicate identities uncertain', () => {
    const report = reviewVeleroStorageLocationDrift({
      fromRevision: 'rev-1',
      toRevision: 'rev-2',
      from: snapshot(
        'rev-1',
        [schedule('rev-1', 'ambiguous'), schedule('rev-1', 'duplicate', 'dupe-target')],
        [
          location('cluster-a', 'velero', 'one', 'default'),
          location('cluster-a', 'velero', 'two', 'default'),
          location('cluster-a', 'velero', 'dupe-target'),
          location('cluster-a', 'velero', 'dupe-target'),
        ],
      ),
      to: snapshot(
        'rev-2',
        [schedule('rev-2', 'ambiguous'), schedule('rev-2', 'duplicate', 'dupe-target')],
        [
          location('cluster-a', 'velero', 'one', 'default'),
          location('cluster-a', 'velero', 'two', 'default'),
          location('cluster-a', 'velero', 'dupe-target'),
        ],
      ),
    });
    expect(report.assessments.map(({ status, reason }) => [status, reason])).toEqual([
      ['unknown', 'ambiguous-default'],
      ['unknown', 'duplicate-location-identity'],
    ]);
    const partial = reviewVeleroStorageLocationDrift({
      fromRevision: 'rev-1',
      toRevision: 'rev-2',
      from: snapshot(
        'rev-1',
        [schedule('rev-1', 'daily', 'target')],
        [location('cluster-a', 'velero', 'target')],
        false,
      ),
      to: snapshot('rev-2', [schedule('rev-2', 'daily', 'target')], [], false),
    });
    expect(partial.assessments[0]).toMatchObject({
      status: 'unknown',
      reason: 'incomplete-inventory',
    });
  });

  it('keeps repeated schedule names separate by cluster', () => {
    const report = reviewVeleroStorageLocationDrift({
      fromRevision: 'rev-1',
      toRevision: 'rev-2',
      from: snapshot(
        'rev-1',
        [
          schedule('rev-1', 'daily', 'primary', 'cluster-a'),
          schedule('rev-1', 'daily', 'one', 'cluster-b'),
        ],
        [
          location('cluster-a', 'velero', 'primary'),
          location('cluster-b', 'velero', 'one'),
          location('cluster-b', 'velero', 'two'),
        ],
      ),
      to: snapshot(
        'rev-2',
        [
          schedule('rev-2', 'daily', 'primary', 'cluster-a'),
          schedule('rev-2', 'daily', 'two', 'cluster-b'),
        ],
        [
          location('cluster-a', 'velero', 'primary'),
          location('cluster-b', 'velero', 'one'),
          location('cluster-b', 'velero', 'two'),
        ],
      ),
    });
    expect(report.assessments.map((item) => [item.schedule.clusterId, item.status])).toEqual([
      ['cluster-a', 'unchanged'],
      ['cluster-b', 'changed'],
    ]);
  });
});
