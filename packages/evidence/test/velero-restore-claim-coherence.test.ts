import { describe, expect, it } from 'vitest';
import {
  reviewVeleroRestoreClaimCoherence,
  type VeleroRestoreClaimObservation,
  type VeleroRestoreVolumeRef,
} from '../src/velero-restore-claim-coherence.js';

const volume = (namespace: string, name: string, volumeName = 'data'): VeleroRestoreVolumeRef => ({
  workload: { namespace, kind: 'Deployment', name },
  volumeName,
});
const observation = (
  selectedVolume: VeleroRestoreVolumeRef,
  snapshotName: string | null,
  targetNamespace = 'restore',
  claimName = 'shared',
  line = 1,
): VeleroRestoreClaimObservation => ({
  volume: selectedVolume,
  targetClaim: { namespace: targetNamespace, name: claimName },
  capturedSnapshot: snapshotName === null ? null : { namespace: 'velero', name: snapshotName },
  source: { file: 'restore/plan.yaml', line },
});
const review = (observations: VeleroRestoreClaimObservation[]) =>
  reviewVeleroRestoreClaimCoherence({ observations, unresolved: [] });

describe('reviewVeleroRestoreClaimCoherence', () => {
  it('accepts two consumers of one target claim from the same snapshot', () => {
    expect(
      review([
        observation(volume('prod', 'api'), 'daily'),
        observation(volume('prod', 'worker'), 'daily'),
      ]).claims[0],
    ).toMatchObject({
      status: 'consistent',
      capturedSnapshots: [{ namespace: 'velero', name: 'daily' }],
    });
  });

  it('reports conflicting captured identities with affected workload and volume references', () => {
    const result = review([
      observation(volume('prod', 'api'), 'daily'),
      observation(volume('prod', 'worker'), 'weekly', 'restore', 'shared', 2),
    ]);
    expect(result.claims[0]).toMatchObject({
      status: 'conflict',
      references: [
        { volume: { workload: { name: 'api' } } },
        { volume: { workload: { name: 'worker' } } },
      ],
    });
  });

  it('keeps equal claim names in different target namespaces separate', () => {
    expect(
      review([
        observation(volume('prod', 'api'), 'daily', 'restore-a', 'shared'),
        observation(volume('prod', 'worker'), 'weekly', 'restore-b', 'shared'),
      ]).claims,
    ).toHaveLength(2);
  });

  it('uses explicit target remapping when grouping claims', () => {
    expect(
      review([
        observation(volume('prod', 'api'), 'daily', 'target-a', 'claim-a'),
        observation(volume('stage', 'worker'), 'weekly', 'target-b', 'claim-a'),
      ]).claims,
    ).toHaveLength(2);
  });

  it('distinguishes missing volume data from a proven conflict', () => {
    expect(
      review([
        observation(volume('prod', 'api'), 'daily'),
        observation(volume('prod', 'worker'), null, 'restore', 'shared', 2),
      ]).claims[0]?.status,
    ).toBe('unknown');
  });

  it('reports unresolved selections without inventing a target claim', () => {
    const result = reviewVeleroRestoreClaimCoherence({
      observations: [],
      unresolved: [
        { volume: volume('prod', 'api'), source: { file: 'restore/plan.yaml', line: 3 } },
      ],
    });
    expect(result.unresolved).toHaveLength(1);
    expect(result.claims).toHaveLength(0);
  });

  it('deduplicates repeated equivalent observations and sorts deterministically', () => {
    const one = observation(volume('prod', 'api'), 'daily');
    const result = review([one, one, observation(volume('prod', 'worker'), 'daily')]);
    expect(result.claims[0]?.references).toHaveLength(2);
    expect(review([observation(volume('prod', 'worker'), 'daily'), one])).toEqual(result);
  });

  it('rejects ambiguous identities and oversized input', () => {
    expect(() =>
      review([
        observation(volume('prod', 'api'), 'daily'),
        {
          ...observation(volume('prod', 'api'), 'weekly'),
          targetClaim: { namespace: 'restore', name: '' },
        },
      ]),
    ).toThrow('invalid normalized input');
    expect(() =>
      review(
        Array.from({ length: 1001 }, (_, i) => observation(volume('prod', 'api' + i), 'daily')),
      ),
    ).toThrow('invalid normalized input');
  });
});
