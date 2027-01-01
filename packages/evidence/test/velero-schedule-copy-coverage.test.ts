import { describe, expect, it } from 'vitest';
import {
  reviewVeleroScheduleCopyCoverage,
  type VeleroRequiredVolume,
  type VeleroScheduleCopyObservation,
} from '../src/velero-schedule-copy-coverage.js';

const workload = (namespace = 'prod', name = 'api') => ({ namespace, kind: 'Deployment', name });
const data: VeleroRequiredVolume[] = [
  { name: 'data', claimName: 'api-data' },
  { name: 'logs', claimName: 'api-logs' },
];
const source = (line: number) => ({ file: 'deploy/velero.yaml', line });
const schedule = (
  patch: Partial<VeleroScheduleCopyObservation> = {},
): VeleroScheduleCopyObservation => ({
  namespace: 'velero',
  name: 'daily',
  state: 'enabled',
  workloadSelection: { kind: 'explicit', workloads: [workload()] },
  volumeSelection: { kind: 'explicit', included: data },
  source: source(1),
  ...patch,
});
const review = (patch: Partial<Parameters<typeof reviewVeleroScheduleCopyCoverage>[0]> = {}) =>
  reviewVeleroScheduleCopyCoverage({
    inventoryComplete: true,
    workload: workload(),
    requiredVolumes: data,
    requireCoSelection: true,
    schedules: [],
    ...patch,
  });

describe('reviewVeleroScheduleCopyCoverage', () => {
  it('does not combine complementary partial schedules into a joint recovery point', () => {
    const result = review({
      schedules: [
        schedule({ name: 'data', volumeSelection: { kind: 'explicit', included: [data[0]!] } }),
        schedule({ name: 'logs', volumeSelection: { kind: 'explicit', included: [data[1]!] } }),
      ],
    });
    expect(result.satisfied).toBe(false);
    expect(result.jointlySelectedSchedules).toEqual([]);
    expect(result.independentlyProtectedVolumes).toEqual(data);
    expect(result.candidates.map((c) => c.missingVolumes)).toEqual([[data[1]], [data[0]]]);
  });

  it('qualifies one enabled schedule selecting the workload and all required data', () => {
    expect(review({ schedules: [schedule()] })).toMatchObject({
      satisfied: true,
      jointlySelectedSchedules: [{ id: 'velero/daily' }],
    });
  });

  it('does not qualify a paused complete schedule', () => {
    expect(review({ schedules: [schedule({ state: 'paused' })] })).toMatchObject({
      satisfied: false,
      jointlySelectedSchedules: [],
      independentlyProtectedVolumes: [],
    });
  });

  it('keeps same workload names in different namespaces distinct', () => {
    expect(
      review({
        schedules: [
          schedule({ workloadSelection: { kind: 'explicit', workloads: [workload('stage')] } }),
        ],
      }).satisfied,
    ).toBe(false);
  });

  it('preserves unknown selection and incomplete inventory uncertainty', () => {
    expect(
      review({ schedules: [schedule({ workloadSelection: { kind: 'unknown' } })] }),
    ).toMatchObject({
      satisfied: 'unknown',
      candidates: [
        { workloadSelected: 'unknown', uncertaintyReasons: ['unknown-workload-selection'] },
      ],
    });
    expect(review({ inventoryComplete: false }).satisfied).toBe('unknown');
    expect(
      review({ schedules: [schedule({ volumeSelection: { kind: 'unknown' } })] }).satisfied,
    ).toBe('unknown');
  });

  it('honors caller choice to accept independently protected volumes while reporting joint schedules separately', () => {
    const result = review({
      requireCoSelection: false,
      schedules: [
        schedule({ name: 'data', volumeSelection: { kind: 'explicit', included: [data[0]!] } }),
        schedule({ name: 'logs', volumeSelection: { kind: 'explicit', included: [data[1]!] } }),
      ],
    });
    expect(result.satisfied).toBe(true);
    expect(result.jointlySelectedSchedules).toEqual([]);
    expect(result.independentlyProtectedVolumes).toEqual(data);
  });
});
