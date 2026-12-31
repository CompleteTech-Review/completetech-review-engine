import { describe, expect, it } from 'vitest';
import {
  reviewVeleroRestoreVolumeFit,
  type VeleroBackupVolumeCapture,
  type VeleroRestoreVolumeRef,
} from '../src/velero-restore-volume-fit.js';

const volume = (namespace = 'prod', claimName = 'api-claim'): VeleroRestoreVolumeRef => ({
  workload: { namespace, kind: 'Deployment', name: 'api' },
  volumeName: 'data',
  claimName,
});
const backup = (patch: Partial<VeleroBackupVolumeCapture> = {}): VeleroBackupVolumeCapture => ({
  namespace: 'velero',
  name: 'daily',
  captureStatus: 'known',
  workloadMetadata: [volume().workload],
  volumeData: [volume()],
  source: { file: 'backup/inventory.json', line: 4 },
  ...patch,
});
const review = (patch: Partial<Parameters<typeof reviewVeleroRestoreVolumeFit>[0]> = {}) =>
  reviewVeleroRestoreVolumeFit({
    requiredVolumes: [volume()],
    selectedBackup: { namespace: 'velero', name: 'daily' },
    backups: [backup()],
    restoreSelection: {
      kind: 'explicit',
      included: [volume()],
      excluded: [],
      source: { file: 'restore/plan.yaml', line: 8 },
    },
    ...patch,
  });

describe('reviewVeleroRestoreVolumeFit', () => {
  it('reports a complete compatible selection from the selected backup', () => {
    const result = review();
    expect(result).toMatchObject({ evidenceLevel: 'model_inferred' });
    expect(result.assessments[0]).toMatchObject({
      status: 'fits',
      sourceDataPresent: true,
      selectedForRestore: true,
      workloadMetadataPresent: true,
      evidenceLevel: 'model_inferred',
    });
  });

  it('keeps same claim and workload names in different namespaces distinct', () => {
    expect(review({ requiredVolumes: [volume('stage')] }).assessments[0]).toMatchObject({
      status: 'missing-source-data',
      sourceDataPresent: false,
      workloadMetadataPresent: false,
    });
  });

  it('does not borrow volume data from a different backup', () => {
    expect(
      review({
        backups: [backup({ name: 'selected', volumeData: [] }), backup({ name: 'other' })],
        selectedBackup: { namespace: 'velero', name: 'selected' },
      }).assessments[0],
    ).toMatchObject({ status: 'missing-source-data', sourceDataPresent: false });
  });

  it('does not treat workload object metadata as volume data', () => {
    expect(review({ backups: [backup({ volumeData: [] })] }).assessments[0]).toMatchObject({
      status: 'missing-source-data',
      sourceDataPresent: false,
      workloadMetadataPresent: true,
    });
  });

  it('reports explicit restore exclusions separately from missing source data', () => {
    expect(
      review({
        restoreSelection: {
          kind: 'explicit',
          included: [],
          excluded: [volume()],
          source: { file: 'restore/plan.yaml', line: 11 },
        },
      }).assessments[0],
    ).toMatchObject({
      status: 'excluded-by-restore',
      sourceDataPresent: true,
      selectedForRestore: false,
    });
  });

  it('treats omission from an explicit selection as excluded', () => {
    expect(
      review({
        restoreSelection: {
          kind: 'explicit',
          included: [],
          excluded: [],
          source: { file: 'restore/plan.yaml', line: 11 },
        },
      }).assessments[0]?.status,
    ).toBe('excluded-by-restore');
  });

  it('preserves unknown capture and unknown restore selection', () => {
    expect(
      review({ backups: [backup({ captureStatus: 'unknown', volumeData: [] })] }).assessments[0],
    ).toMatchObject({ status: 'unknown', sourceDataPresent: 'unknown' });
    expect(
      review({
        restoreSelection: { kind: 'unknown', source: { file: 'restore/plan.yaml', line: 12 } },
      }).assessments[0],
    ).toMatchObject({ status: 'unknown', selectedForRestore: 'unknown' });
  });

  it('keeps claim identity mismatches uncertain', () => {
    expect(
      review({ backups: [backup({ volumeData: [volume('prod', 'other-claim')] })] }).assessments[0],
    ).toMatchObject({ status: 'unknown', sourceDataPresent: 'unknown' });
  });

  it('sorts evidence deterministically and does not mutate inputs', () => {
    const input = {
      requiredVolumes: [volume('stage'), volume()],
      selectedBackup: { namespace: 'velero', name: 'daily' },
      backups: [backup()],
      restoreSelection: {
        kind: 'explicit' as const,
        included: [volume(), volume('stage')],
        excluded: [],
        source: { file: 'restore/plan.yaml', line: 8 },
      },
    };
    const before = structuredClone(input);
    const result = reviewVeleroRestoreVolumeFit(input);
    expect(input).toEqual(before);
    expect(result.assessments.map((item) => item.volume.workload.namespace)).toEqual([
      'prod',
      'stage',
    ]);
  });

  it('rejects duplicate requirements, contradictory selections, and oversized input generically', () => {
    expect(() => review({ requiredVolumes: [volume(), volume()] })).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      review({
        restoreSelection: {
          kind: 'explicit',
          included: [volume()],
          excluded: [volume()],
          source: { file: 'restore/plan.yaml', line: 8 },
        },
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      review({ requiredVolumes: Array.from({ length: 1001 }, (_, i) => volume(`ns${i}`)) }),
    ).toThrow('invalid normalized input');
  });
});
