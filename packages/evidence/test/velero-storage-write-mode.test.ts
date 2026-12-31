import { describe, expect, it } from 'vitest';
import { reviewVeleroStorageWriteMode } from '../src/velero-storage-write-mode.js';

const location = (
  namespace: string,
  name: string,
  defaultStatus: 'default' | 'not-default' | 'unknown' = 'not-default',
) => ({ namespace, name, defaultStatus });

const schedule = (
  namespace: string,
  name: string,
  storageLocationName?: string,
  paused: boolean | 'unknown' = false,
  revision = 'rev-1',
) => ({
  namespace,
  name,
  paused,
  revision,
  ...(storageLocationName ? { storageLocationName } : {}),
});

const mode = (
  namespace: string,
  locationName: string,
  accessMode: 'read-only' | 'read-write' | 'unknown',
  revision = 'rev-1',
  use: 'backup' | 'restore-only' = 'backup',
) => ({ namespace, locationName, accessMode, revision, use });

describe('reviewVeleroStorageWriteMode', () => {
  it('flags active schedules for read-only explicit and uniquely defaulted destinations', () => {
    const report = reviewVeleroStorageWriteMode({
      revision: 'rev-1',
      inventory: {
        revision: 'rev-1',
        complete: true,
        locations: [
          location('team-a', 'archive'),
          location('team-b', 'default-archive', 'default'),
        ],
      },
      schedules: [schedule('team-a', 'daily', 'archive'), schedule('team-b', 'hourly')],
      modes: [
        mode('team-a', 'archive', 'read-only'),
        mode('team-b', 'default-archive', 'read-only'),
      ],
    });
    expect(report.observations.map(({ status, location: ref }) => [status, ref?.name])).toEqual([
      ['read-only-destination', 'archive'],
      ['read-only-destination', 'default-archive'],
    ]);
    expect(report.evidenceLevel).toBe('model_inferred');
  });

  it('keeps paused schedules and missing locations distinct', () => {
    const report = reviewVeleroStorageWriteMode({
      revision: 'rev-1',
      inventory: { revision: 'rev-1', complete: true, locations: [] },
      schedules: [schedule('team-a', 'paused', 'gone', true), schedule('team-a', 'active', 'gone')],
      modes: [],
    });
    expect(
      report.observations.map(({ status, locationStatus }) => [status, locationStatus]),
    ).toEqual([
      ['missing-location', 'missing'],
      ['paused', 'missing'],
    ]);
  });

  it('distinguishes unknown, contradictory and stale mode evidence', () => {
    const report = reviewVeleroStorageWriteMode({
      revision: 'rev-1',
      inventory: {
        revision: 'rev-1',
        complete: true,
        locations: [
          location('team-a', 'uncertain'),
          location('team-a', 'conflict'),
          location('team-a', 'stale'),
        ],
      },
      schedules: [
        schedule('team-a', 'uncertain', 'uncertain'),
        schedule('team-a', 'conflict', 'conflict'),
        schedule('team-a', 'stale', 'stale'),
      ],
      modes: [
        mode('team-a', 'uncertain', 'unknown'),
        mode('team-a', 'conflict', 'read-only'),
        mode('team-a', 'conflict', 'read-write'),
        mode('team-a', 'stale', 'read-only', 'rev-0'),
      ],
    });
    expect(report.observations.map(({ status }) => status)).toEqual([
      'conflicting-mode',
      'stale-mode-evidence',
      'uncertain-mode',
    ]);
  });

  it('scopes duplicate names by namespace, recognizes a writable control, and keeps restore-only use distinct', () => {
    const report = reviewVeleroStorageWriteMode({
      revision: 'rev-1',
      inventory: {
        revision: 'rev-1',
        complete: true,
        locations: [
          location('team-a', 'shared'),
          location('team-b', 'shared'),
          location('team-a', 'restore'),
        ],
      },
      schedules: [
        schedule('team-a', 'daily', 'shared'),
        schedule('team-b', 'daily', 'shared'),
        schedule('team-a', 'restore-use', 'restore'),
      ],
      modes: [
        mode('team-a', 'shared', 'read-only'),
        mode('team-b', 'shared', 'read-write'),
        mode('team-a', 'restore', 'read-only', 'rev-1', 'restore-only'),
      ],
    });
    expect(report.observations.map(({ status }) => status)).toEqual([
      'read-only-destination',
      'restore-only',
      'writable-destination',
    ]);
  });

  it('marks schedules uncertain when inventory is stale and is deterministic for reordered inputs', () => {
    const input = {
      revision: 'rev-1',
      inventory: { revision: 'rev-0', complete: true, locations: [location('team-a', 'archive')] },
      schedules: [schedule('team-a', 'daily', 'archive')],
      modes: [mode('team-a', 'archive', 'read-only')],
    };
    const report = reviewVeleroStorageWriteMode(input);
    expect(report.observations[0]).toMatchObject({
      status: 'uncertain-location',
      locationStatus: 'unknown',
    });
    expect(reviewVeleroStorageWriteMode(input)).toEqual(report);
    expect(report.checkerVersion).toBe('1.0.0');
  });

  it('rejects malformed or over-limit offline inputs', () => {
    expect(() =>
      reviewVeleroStorageWriteMode({
        revision: 'rev-1',
        schedules: [schedule('team-a', 'daily')],
        modes: [{ ...mode('team-a', 'archive', 'read-only'), accessMode: 'maybe' }],
      } as unknown as Parameters<typeof reviewVeleroStorageWriteMode>[0]),
    ).toThrow('invalid normalized input');
    expect(() =>
      reviewVeleroStorageWriteMode({
        revision: 'rev-1',
        schedules: [],
        modes: Array(1001).fill(mode('a', 'b', 'unknown')),
      }),
    ).toThrow('invalid normalized input');
  });
});
