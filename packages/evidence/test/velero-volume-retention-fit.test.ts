import { describe, expect, it } from 'vitest';
import { reviewVeleroVolumeRetentionFit } from '../src/velero-volume-retention-fit.js';
import type { RequiredPersistentVolume } from '../src/velero-volume-coverage.js';

const volume = (namespace = 'prod'): RequiredPersistentVolume => ({
  workload: { namespace, kind: 'Deployment', name: 'api' },
  volumeName: 'data',
  claimName: 'api-claim',
});
const source = (line: number) => ({ file: 'config/velero.yaml', line });
const schedule = (name: string, retentionHours: number, namespace = 'velero', selected = true) => ({
  namespace,
  name,
  state: 'enabled' as 'enabled' | 'disabled' | 'unknown',
  selection: {
    kind: 'explicit' as const,
    workloads: selected ? [volume().workload] : [],
  },
  volumeData: {
    kind: 'explicit' as const,
    included: selected ? [volume()] : [],
    excluded: [],
  },
  source: source(1),
  retention: retentionHours,
});
const run = (schedules: ReturnType<typeof schedule>[], objectiveHours = 48) =>
  reviewVeleroVolumeRetentionFit({
    volumeCoverage: {
      inventoryComplete: true,
      requiredVolumes: [volume()],
      schedules: schedules.map(({ retention: _retention, ...item }) => item),
      alternateMechanisms: [],
    },
    retentionObjectives: {
      inventoryComplete: true,
      objectives: schedules.map(({ namespace, name }) => ({
        namespace,
        name,
        quantity: objectiveHours,
        unit: 'hour' as const,
      })),
      schedules: schedules.map(({ namespace, name, retention }, index) => ({
        namespace,
        name,
        source: source(index + 1),
        lifetime: { status: 'resolved' as const, quantity: retention, unit: 'hour' as const },
      })),
    },
  }).assessments[0]!;

describe('reviewVeleroVolumeRetentionFit', () => {
  it('requires one schedule to include the volume and meet retention', () => {
    expect(
      run([schedule('long-definition-only', 168, 'velero', false), schedule('volume-short', 24)]),
    ).toMatchObject({ status: 'shortfall', shortfallSchedules: [{ id: 'velero/volume-short' }] });
  });

  it('does not combine complementary schedules', () => {
    expect(
      run([schedule('selects-volume', 24), schedule('long-retention', 168, 'velero', false)]),
    ).toMatchObject({ status: 'shortfall', qualifyingSchedules: [] });
  });

  it('joins schedules by namespace and name', () => {
    expect(run([schedule('daily', 24), schedule('daily', 72, 'other')])).toMatchObject({
      status: 'meets-objective',
      shortfallSchedules: [{ id: 'velero/daily' }],
      qualifyingSchedules: [{ id: 'other/daily' }],
    });
  });

  it('ignores disabled schedules for qualification', () => {
    const disabled = { ...schedule('disabled-long', 168), state: 'disabled' as const };
    expect(run([disabled])).toMatchObject({ status: 'uncovered', qualifyingSchedules: [] });
  });

  it('accepts the exact retention boundary', () => {
    expect(run([schedule('boundary', 48)])).toMatchObject({
      status: 'meets-objective',
      qualifyingSchedules: [{ id: 'velero/boundary' }],
    });
  });

  it('keeps a missing default unknown', () => {
    const result = reviewVeleroVolumeRetentionFit({
      volumeCoverage: {
        inventoryComplete: true,
        requiredVolumes: [volume()],
        schedules: [schedule('defaulted', 48)],
        alternateMechanisms: [],
      },
      retentionObjectives: {
        inventoryComplete: true,
        objectives: [{ namespace: 'velero', name: 'defaulted', quantity: 48, unit: 'hour' }],
        schedules: [
          {
            namespace: 'velero',
            name: 'defaulted',
            source: source(1),
            lifetime: { status: 'missing-default' },
          },
        ],
      },
    });
    expect(result.assessments[0]).toMatchObject({
      status: 'unknown',
      unknownSchedules: [{ id: 'velero/defaulted' }],
    });
  });

  it('allows one qualifying alternate schedule while preserving unresolved alternatives', () => {
    const result = reviewVeleroVolumeRetentionFit({
      volumeCoverage: {
        inventoryComplete: true,
        requiredVolumes: [volume()],
        schedules: [schedule('alternate-good', 72), schedule('alternate-unknown', 72)],
        alternateMechanisms: [],
      },
      retentionObjectives: {
        inventoryComplete: true,
        objectives: [
          { namespace: 'velero', name: 'alternate-good', quantity: 48, unit: 'hour' },
          { namespace: 'velero', name: 'alternate-unknown', quantity: 48, unit: 'hour' },
        ],
        schedules: [
          {
            namespace: 'velero',
            name: 'alternate-good',
            source: source(1),
            lifetime: { status: 'resolved', quantity: 72, unit: 'hour' },
          },
          {
            namespace: 'velero',
            name: 'alternate-unknown',
            source: source(2),
            lifetime: { status: 'unresolved' },
          },
        ],
      },
    });
    expect(result.assessments[0]).toMatchObject({
      status: 'meets-objective',
      qualifyingSchedules: [{ id: 'velero/alternate-good' }],
      unknownSchedules: [{ id: 'velero/alternate-unknown' }],
    });
  });
});
