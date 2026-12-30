import { describe, expect, it } from 'vitest';
import {
  reviewVeleroSnapshotClassDrift,
  type VeleroSnapshotClassDriftInput,
  type VeleroSnapshotClassInventory,
  type VeleroSnapshotClassSchedule,
} from '../src/velero-snapshot-class-drift.js';

const source = { file: 'velero.yaml', line: 12 } as const;
const schedule = (
  cluster: string,
  namespace: string,
  name: string,
  selections: VeleroSnapshotClassSchedule['selections'],
  evidenceComplete = true,
): VeleroSnapshotClassSchedule => ({
  cluster,
  namespace,
  name,
  selections,
  evidenceComplete,
  source,
});
const inventory = (
  cluster: string,
  classes: VeleroSnapshotClassInventory['classes'],
  complete = true,
): VeleroSnapshotClassInventory => ({ cluster, complete, classes });
const selection = (volume: string, className: string) => ({ volume, className });
const run = (
  baselineSchedules: readonly VeleroSnapshotClassSchedule[],
  currentSchedules: readonly VeleroSnapshotClassSchedule[],
  baselineInventories: readonly VeleroSnapshotClassInventory[],
  currentInventories: readonly VeleroSnapshotClassInventory[],
): VeleroSnapshotClassDriftInput => ({
  baseline: { revision: 'base', schedules: baselineSchedules, inventories: baselineInventories },
  current: { revision: 'head', schedules: currentSchedules, inventories: currentInventories },
});

describe('reviewVeleroSnapshotClassDrift', () => {
  it('accepts a class rename when the explicit selection is updated to the same driver', () => {
    const report = reviewVeleroSnapshotClassDrift(
      run(
        [schedule('prod', 'backup', 'daily', [selection('data', 'old')])],
        [schedule('prod', 'backup', 'daily', [selection('data', 'new')])],
        [inventory('prod', [{ name: 'old', driver: 'csi.example' }])],
        [inventory('prod', [{ name: 'new', driver: 'csi.example' }])],
      ),
    );
    expect(report.drift).toEqual([]);
  });

  it('keeps same named classes in separate clusters distinct', () => {
    const report = reviewVeleroSnapshotClassDrift(
      run(
        [
          schedule('east', 'backup', 'daily', [selection('data', 'gold')]),
          schedule('west', 'backup', 'daily', [selection('data', 'gold')]),
        ],
        [
          schedule('east', 'backup', 'daily', [selection('data', 'gold')]),
          schedule('west', 'backup', 'daily', [selection('data', 'gold')]),
        ],
        [
          inventory('east', [{ name: 'gold', driver: 'driver.a' }]),
          inventory('west', [{ name: 'gold', driver: 'driver.b' }]),
        ],
        [
          inventory('east', [{ name: 'gold', driver: 'driver.a' }]),
          inventory('west', [{ name: 'gold', driver: 'driver.c' }]),
        ],
      ),
    );
    expect(report.drift).toMatchObject([
      { schedule: { cluster: 'west' }, volume: 'data', outcome: 'driver-changed' },
    ]);
  });

  it('keeps duplicate class names ambiguous instead of selecting a driver', () => {
    const report = reviewVeleroSnapshotClassDrift(
      run(
        [schedule('prod', 'backup', 'daily', [selection('data', 'gold')])],
        [schedule('prod', 'backup', 'daily', [selection('data', 'gold')])],
        [inventory('prod', [{ name: 'gold', driver: 'driver.a' }])],
        [
          inventory('prod', [
            { name: 'gold', driver: 'driver.a' },
            { name: 'gold', driver: 'driver.b' },
          ]),
        ],
      ),
    );
    expect(report.drift[0]).toMatchObject({ outcome: 'unknown', reason: 'ambiguous-class' });
  });

  it('reports a formerly resolvable class that is confirmed absent', () => {
    const report = reviewVeleroSnapshotClassDrift(
      run(
        [schedule('prod', 'backup', 'daily', [selection('data', 'gold')])],
        [schedule('prod', 'backup', 'daily', [selection('data', 'gold')])],
        [inventory('prod', [{ name: 'gold', driver: 'driver.a' }])],
        [inventory('prod', [])],
      ),
    );
    expect(report.drift[0]).toMatchObject({ outcome: 'absent', baselineDriver: 'driver.a' });
  });

  it('does not assess volumes without an explicit selection', () => {
    const report = reviewVeleroSnapshotClassDrift(
      run(
        [schedule('prod', 'backup', 'daily', [])],
        [schedule('prod', 'backup', 'daily', [])],
        [inventory('prod', [{ name: 'gold', driver: 'driver.a' }])],
        [inventory('prod', [])],
      ),
    );
    expect(report.drift).toEqual([]);
  });

  it('distinguishes unknown incomplete inventory and incomplete source evidence from absence', () => {
    const report = reviewVeleroSnapshotClassDrift(
      run(
        [
          schedule('prod', 'backup', 'daily', [selection('data', 'gold')]),
          schedule('prod', 'backup', 'weekly', [selection('other', 'gold')]),
        ],
        [
          schedule('prod', 'backup', 'daily', [selection('data', 'gold')]),
          schedule('prod', 'backup', 'weekly', [selection('other', 'gold')], false),
        ],
        [inventory('prod', [{ name: 'gold', driver: 'driver.a' }])],
        [inventory('prod', [], false)],
      ),
    );
    expect(report.drift).toMatchObject([
      { schedule: { name: 'daily' }, outcome: 'unknown', reason: 'incomplete-inventory' },
      { schedule: { name: 'weekly' }, outcome: 'unknown', reason: 'incomplete-source-evidence' },
    ]);
  });
});
