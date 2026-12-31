import { describe, expect, it } from 'vitest';
import { reviewVeleroClaimReplacement } from '../src/velero-claim-replacement.js';
import {
  type RequiredPersistentVolume,
  type VeleroVolumeCoverageInput,
  type VeleroVolumeRef,
} from '../src/velero-volume-coverage.js';

const workload = (namespace = 'prod', name = 'api') => ({
  namespace,
  kind: 'Deployment',
  name,
});
const volume = (claimName?: string, namespace = 'prod'): RequiredPersistentVolume => ({
  workload: workload(namespace),
  volumeName: 'data',
  ...(claimName === undefined ? {} : { claimName }),
});
const source = (line: number) => ({ file: 'deploy/velero.yaml', line });
const inventory = (
  required: RequiredPersistentVolume[],
  included: VeleroVolumeRef[] = [],
  options: Partial<VeleroVolumeCoverageInput> = {},
): VeleroVolumeCoverageInput => ({
  inventoryComplete: true,
  requiredVolumes: required,
  schedules: included.length
    ? [
        {
          namespace: 'velero',
          name: 'daily',
          state: 'enabled',
          selection: { kind: 'explicit', workloads: [workload()] },
          volumeData: { kind: 'explicit', included, excluded: [] },
          source: source(1),
        },
      ]
    : [],
  alternateMechanisms: [],
  ...options,
});

describe('Velero claim replacement', () => {
  it('flags an enabled schedule that still selects only the old claim', () => {
    const old = volume('claim-old');
    const next = volume('claim-new');
    const result = reviewVeleroClaimReplacement({
      baseline: inventory([old], [old]),
      current: inventory([next], [old]),
    });
    expect(result.replacements[0]).toMatchObject({
      beforeClaimName: 'claim-old',
      afterClaimName: 'claim-new',
      status: 'unknown',
      staleClaimReferences: [
        { kind: 'schedule', namespace: 'velero', name: 'daily', selection: 'included' },
      ],
      evidenceLevel: 'model_inferred',
    });
  });

  it('reports current replacement coverage when both claims are explicitly covered', () => {
    const old = volume('claim-old');
    const next = volume('claim-new');
    const result = reviewVeleroClaimReplacement({
      baseline: inventory([old], [old]),
      current: inventory([next], [old, next]),
    });
    expect(result.replacements[0]).toMatchObject({
      status: 'covered',
      staleClaimReferences: [
        { kind: 'schedule', namespace: 'velero', name: 'daily', selection: 'included' },
      ],
    });
  });

  it('keeps schedule declaration conflicts visible for baseline and current claims', () => {
    const old = volume('claim-old');
    const next = volume('claim-new');
    const conflictingInventory = (required: RequiredPersistentVolume) =>
      inventory([required], [], {
        schedules: [
          {
            namespace: 'velero',
            name: 'daily',
            state: 'enabled',
            selection: { kind: 'explicit', workloads: [workload()] },
            volumeData: { kind: 'explicit', included: [next, old], excluded: [] },
            source: source(1),
          },
          {
            namespace: 'velero',
            name: 'daily',
            state: 'enabled',
            selection: { kind: 'explicit', workloads: [workload()] },
            volumeData: { kind: 'explicit', included: [required], excluded: [] },
            source: source(2),
          },
        ],
      });
    const result = reviewVeleroClaimReplacement({
      baseline: conflictingInventory(old),
      current: conflictingInventory(next),
    });

    expect(result.replacements[0]).toMatchObject({
      status: 'unknown',
      baselineStatus: 'unknown',
      baselineCoverage: { uncertaintyReasons: ['conflicting-declarations'] },
      currentCoverage: { uncertaintyReasons: ['conflicting-declarations'] },
    });
  });

  it('keeps alternate mechanism declaration conflicts visible', () => {
    const old = volume('claim-old');
    const next = volume('claim-new');
    const result = reviewVeleroClaimReplacement({
      baseline: inventory([old]),
      current: inventory([next], [], {
        alternateMechanisms: [
          {
            namespace: 'velero',
            name: 'node-agent',
            state: 'enabled',
            volumes: { kind: 'explicit', included: [next, old], excluded: [] },
            source: source(4),
          },
          {
            namespace: 'velero',
            name: 'node-agent',
            state: 'enabled',
            volumes: { kind: 'explicit', included: [next], excluded: [] },
            source: source(5),
          },
        ],
      }),
    });

    expect(result.replacements[0]).toMatchObject({
      status: 'unknown',
      currentCoverage: { uncertaintyReasons: ['conflicting-declarations'] },
    });
  });

  it('keeps same-volume selections without a claim identity uncertain', () => {
    const old = volume('claim-old');
    const next = volume('claim-new');
    const result = reviewVeleroClaimReplacement({
      baseline: inventory([old], [old]),
      current: inventory([next], [volume()]),
    });
    expect(result.replacements[0]).toMatchObject({
      status: 'unknown',
      currentCoverage: {
        status: 'unknown',
        uncertaintyReasons: ['volume-identity-mismatch'],
      },
    });
  });

  it('keeps namespace collisions separate', () => {
    const old = volume('claim-old', 'prod');
    const next = volume('claim-new', 'prod');
    const collision = volume('claim-old', 'stage');
    const result = reviewVeleroClaimReplacement({
      baseline: inventory([old, collision], [old, collision]),
      current: inventory([next, collision], [collision]),
    });
    expect(result.replacements).toHaveLength(1);
    expect(result.replacements[0]).toMatchObject({
      workload: { namespace: 'prod' },
      staleClaimReferences: [],
      status: 'absent',
    });
  });

  it('marks missing claim identities unknown', () => {
    const result = reviewVeleroClaimReplacement({
      baseline: inventory([volume()]),
      current: inventory([volume('claim-new')]),
    });
    expect(result.replacements[0]).toMatchObject({
      beforeClaimName: null,
      afterClaimName: 'claim-new',
      status: 'unknown-claim-identity',
    });
  });

  it('distinguishes explicit exclusion, disabled-only coverage, and incomplete uncertainty', () => {
    const old = volume('claim-old');
    const next = volume('claim-new');
    const excluded = reviewVeleroClaimReplacement({
      baseline: inventory([old], [old]),
      current: inventory([next], [], {
        schedules: [
          {
            namespace: 'velero',
            name: 'daily',
            state: 'enabled',
            selection: { kind: 'explicit', workloads: [workload()] },
            volumeData: { kind: 'explicit', included: [], excluded: [next] },
            source: source(2),
          },
        ],
      }),
    });
    expect(excluded.replacements[0]?.status).toBe('excluded');

    const disabled = reviewVeleroClaimReplacement({
      baseline: inventory([old]),
      current: inventory([next], [], {
        schedules: [
          {
            namespace: 'velero',
            name: 'daily',
            state: 'disabled',
            selection: { kind: 'explicit', workloads: [workload()] },
            volumeData: { kind: 'explicit', included: [next], excluded: [] },
            source: source(3),
          },
        ],
      }),
    });
    expect(disabled.replacements[0]?.status).toBe('disabled-only');

    const incomplete = reviewVeleroClaimReplacement({
      baseline: inventory([old]),
      current: inventory([next], [], { inventoryComplete: false }),
    });
    expect(incomplete.replacements[0]?.status).toBe('unknown');
  });

  it('recognizes independently declared alternate coverage of the replacement claim', () => {
    const old = volume('claim-old');
    const next = volume('claim-new');
    const result = reviewVeleroClaimReplacement({
      baseline: inventory([old], [old]),
      current: inventory([next], [old], {
        alternateMechanisms: [
          {
            namespace: 'velero',
            name: 'node-agent',
            state: 'enabled',
            volumes: { kind: 'explicit', included: [next], excluded: [] },
            source: source(9),
          },
        ],
      }),
    });
    expect(result.replacements[0]).toMatchObject({
      status: 'covered',
      currentCoverage: { alternateMechanisms: [{ id: 'velero/node-agent' }] },
      staleClaimReferences: [{ kind: 'schedule', name: 'daily', selection: 'included' }],
    });
  });
});
