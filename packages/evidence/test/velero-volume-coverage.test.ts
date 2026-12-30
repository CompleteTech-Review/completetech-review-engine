import { describe, expect, it } from 'vitest';
import {
  reviewVeleroVolumeCoverage,
  type RequiredPersistentVolume,
  type VeleroScheduleVolumeObservation,
} from '../src/velero-volume-coverage.js';

const volume = (
  namespace = 'prod',
  workloadName = 'api',
  volumeName = 'data',
): RequiredPersistentVolume => ({
  workload: { namespace, kind: 'Deployment', name: workloadName },
  volumeName,
  claimName: `${workloadName}-claim`,
});
const src = (line: number) => ({ file: 'deploy/velero.yaml', line });
const schedule = (
  patch: Partial<VeleroScheduleVolumeObservation> = {},
): VeleroScheduleVolumeObservation => ({
  namespace: 'velero',
  name: 'daily',
  state: 'enabled',
  selection: { kind: 'explicit', workloads: [volume().workload] },
  volumeData: { kind: 'explicit', included: [volume()], excluded: [] },
  source: src(1),
  ...patch,
});
const assess = (input: Partial<Parameters<typeof reviewVeleroVolumeCoverage>[0]> = {}) =>
  reviewVeleroVolumeCoverage({
    inventoryComplete: true,
    requiredVolumes: [volume()],
    schedules: [],
    alternateMechanisms: [],
    ...input,
  }).assessments[0]!;

describe('reviewVeleroVolumeCoverage', () => {
  it('counts explicitly included volume data and keeps workload definition coverage separate', () => {
    expect(assess({ schedules: [schedule()] })).toMatchObject({
      status: 'covered',
      workloadDefinitionSchedules: [{ id: 'velero/daily' }],
      coveringSchedules: [{ id: 'velero/daily' }],
    });
  });

  it('does not treat a backed up workload definition as volume data coverage', () => {
    const result = assess({
      schedules: [schedule({ volumeData: { kind: 'explicit', included: [], excluded: [] } })],
    });
    expect(result.status).toBe('absent');
    expect(result.workloadDefinitionSchedules).toHaveLength(1);
    expect(result.coveringSchedules).toEqual([]);
  });

  it('reports an explicitly excluded volume', () => {
    expect(
      assess({
        schedules: [
          schedule({ volumeData: { kind: 'explicit', included: [], excluded: [volume()] } }),
        ],
      }),
    ).toMatchObject({ status: 'excluded', excludingSchedules: [{ id: 'velero/daily' }] });
  });

  it('keeps enabled explicit exclusion ahead of disabled exclusion', () => {
    expect(
      assess({
        schedules: [
          schedule({
            name: 'enabled',
            volumeData: { kind: 'explicit', included: [], excluded: [volume()] },
          }),
          schedule({
            name: 'disabled',
            state: 'disabled',
            volumeData: { kind: 'explicit', included: [], excluded: [volume()] },
          }),
        ],
      }),
    ).toMatchObject({ status: 'excluded', excludingSchedules: [{ id: 'velero/enabled' }] });
  });

  it('counts explicitly enabled alternate filesystem coverage', () => {
    expect(
      assess({
        alternateMechanisms: [
          {
            namespace: 'velero',
            name: 'node-agent',
            state: 'enabled',
            volumes: { kind: 'explicit', included: [volume()], excluded: [] },
            source: src(9),
          },
        ],
      }),
    ).toMatchObject({ status: 'covered', alternateMechanisms: [{ id: 'velero/node-agent' }] });
  });

  it('does not count disabled or unknown alternate mechanisms as confirmed coverage', () => {
    for (const state of ['disabled', 'unknown'] as const) {
      expect(
        assess({
          alternateMechanisms: [
            {
              namespace: 'velero',
              name: 'node-agent',
              state,
              volumes: { kind: 'explicit', included: [volume()], excluded: [] },
              source: src(9),
            },
          ],
        }).status,
      ).toBe(state === 'disabled' ? 'disabled-only' : 'unknown');
    }
  });

  it('keeps same workload and volume names in different namespaces distinct', () => {
    const required = volume('stage');
    expect(assess({ requiredVolumes: [required], schedules: [schedule()] }).status).toBe('absent');
  });

  it('keeps claim-name mismatches uncertain in either direction', () => {
    const requiredWithClaim = volume();
    const { claimName: _claimName, ...requiredWithoutClaim } = requiredWithClaim;
    for (const [required, included] of [
      [requiredWithClaim, requiredWithoutClaim],
      [requiredWithoutClaim, requiredWithClaim],
    ] as const) {
      expect(
        assess({
          requiredVolumes: [required],
          schedules: [
            schedule({
              volumeData: { kind: 'explicit', included: [included], excluded: [] },
            }),
          ],
        }),
      ).toMatchObject({ status: 'unknown', uncertaintyReasons: ['volume-identity-mismatch'] });
    }
  });

  it('preserves unknown selectors and inherited effective volume selection', () => {
    const unknownWorkload = schedule({
      selection: { kind: 'unknown' },
      volumeData: { kind: 'explicit', included: [], excluded: [] },
    });
    const inherited = schedule({ volumeData: { kind: 'unknown' } });
    expect(assess({ schedules: [unknownWorkload] })).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['unknown-workload-selection'],
    });
    expect(assess({ schedules: [inherited] })).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['unknown-volume-data-selection'],
    });
  });

  it('preserves incomplete inventory for otherwise absent coverage', () => {
    expect(assess({ inventoryComplete: false })).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['incomplete-inventory'],
    });
  });

  it('reports conflicting declarations without choosing a winner', () => {
    const result = reviewVeleroVolumeCoverage({
      inventoryComplete: true,
      requiredVolumes: [volume()],
      schedules: [schedule(), schedule({ state: 'disabled', source: src(2) })],
      alternateMechanisms: [],
    });
    expect(result.conflicts[0]).toMatchObject({ id: 'velero/daily', reasons: ['state-mismatch'] });
    expect(result.assessments[0]).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['conflicting-declarations'],
    });
  });

  it('reports conflicting alternate declarations without choosing a winner or depending on order', () => {
    const enabled = {
      namespace: 'velero',
      name: 'node-agent',
      state: 'enabled' as const,
      volumes: { kind: 'explicit' as const, included: [volume()], excluded: [] },
      source: src(9),
    };
    const disabled = { ...enabled, state: 'disabled' as const, source: src(10) };
    for (const alternateMechanisms of [
      [enabled, disabled],
      [disabled, enabled],
    ]) {
      const result = reviewVeleroVolumeCoverage({
        inventoryComplete: true,
        requiredVolumes: [volume()],
        schedules: [],
        alternateMechanisms,
      });
      expect(result.conflicts).toMatchObject([
        { id: 'velero/node-agent', reasons: ['state-mismatch'] },
      ]);
      expect(result.assessments[0]).toMatchObject({
        status: 'unknown',
        uncertaintyReasons: ['conflicting-declarations'],
      });
    }
  });

  it('rejects duplicate requirements and malformed input generically', () => {
    expect(() =>
      reviewVeleroVolumeCoverage({
        inventoryComplete: true,
        requiredVolumes: [volume(), volume()],
        schedules: [],
        alternateMechanisms: [],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      reviewVeleroVolumeCoverage({
        inventoryComplete: true,
        requiredVolumes: [volume()],
        schedules: [{ ...schedule(), source: { file: '/private/path', line: 0 } }],
        alternateMechanisms: [],
      }),
    ).toThrow('invalid normalized input');
  });
});
