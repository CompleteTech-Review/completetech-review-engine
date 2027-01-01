import { describe, expect, it } from 'vitest';
import { reviewVeleroRestoreCapacityFit } from '../src/velero-restore-capacity-fit.js';
import type {
  VeleroRestoreCapacityFitInput,
  VeleroRestoreCapacityVolume,
  VeleroTargetClaim,
} from '../src/velero-restore-capacity-fit.js';

const volume = (namespace = 'prod', volumeName = 'data', claimName = 'source-data') => ({
  workload: { namespace, kind: 'Deployment', name: 'api' },
  volumeName,
  claimName,
});
const target = (namespace = 'prod', name = 'target-data', capacityBytes = '20000000000') => ({
  namespace,
  name,
  capacityBytes,
});
const source = (line: number) => ({ file: 'backup/restore.yaml', line });
const setup = (patch: Partial<VeleroRestoreCapacityFitInput> = {}) => {
  const required: VeleroRestoreCapacityVolume = {
    volume: volume(),
    minimumCapacityBytes: '10000000000',
    source: source(2),
  };
  const claim: VeleroTargetClaim = {
    claim: { namespace: 'prod', name: 'target-data' },
    capacityBytes: '20000000000',
    source: source(9),
  };
  return reviewVeleroRestoreCapacityFit({
    requiredVolumes: [required],
    capture: { kind: 'captured', volumes: [volume()], source: source(1) },
    mappings: [{ sourceVolume: volume(), targetClaim: target(), source: source(5) }],
    restorePlan: { kind: 'explicit', selectedClaims: [target()], source: source(7) },
    targetClaims: [claim],
    ...patch,
  });
};

describe('reviewVeleroRestoreCapacityFit', () => {
  it('reports only a smaller explicitly selected target as a model inferred capacity mismatch', () => {
    const result = setup({
      targetClaims: [
        {
          claim: { namespace: 'prod', name: 'target-data' },
          capacityBytes: '9999999999',
          source: source(9),
        },
      ],
      mappings: [
        {
          sourceVolume: volume(),
          targetClaim: target('prod', 'target-data', '9999999999'),
          source: source(5),
        },
      ],
      restorePlan: {
        kind: 'explicit',
        selectedClaims: [target('prod', 'target-data', '9999999999')],
        source: source(7),
      },
    });
    expect(result.assessments[0]).toMatchObject({
      status: 'undersized',
      evidenceLevel: 'model_inferred',
    });
    expect(result.mismatches).toHaveLength(1);
    expect(result.mismatches[0]).toMatchObject({
      minimumCapacityBytes: '10000000000',
      targetCapacityBytes: '9999999999',
      shortfallBytes: '1',
      evidenceLevel: 'model_inferred',
    });
  });

  it('treats equal sizes as fitting and compares very large exact byte counts', () => {
    const large = '999999999999999999999999999999999999';
    const result = setup({
      requiredVolumes: [{ volume: volume(), minimumCapacityBytes: large, source: source(2) }],
      targetClaims: [
        {
          claim: { namespace: 'prod', name: 'target-data' },
          capacityBytes: large,
          source: source(9),
        },
      ],
      mappings: [
        {
          sourceVolume: volume(),
          targetClaim: target('prod', 'target-data', large),
          source: source(5),
        },
      ],
      restorePlan: {
        kind: 'explicit',
        selectedClaims: [target('prod', 'target-data', large)],
        source: source(7),
      },
    });
    expect(result.assessments[0]!.status).toBe('fits');
    expect(result.mismatches).toEqual([]);
  });

  it('supports namespace remapping and shared target claims', () => {
    const second = volume('prod', 'logs', 'source-logs');
    const sharedTarget = target('recovery', 'shared');
    const result = setup({
      requiredVolumes: [
        { volume: volume(), minimumCapacityBytes: '10', source: source(2) },
        { volume: second, minimumCapacityBytes: '20', source: source(3) },
      ],
      capture: { kind: 'captured', volumes: [volume(), second], source: source(1) },
      mappings: [
        { sourceVolume: volume(), targetClaim: sharedTarget, source: source(5) },
        { sourceVolume: second, targetClaim: sharedTarget, source: source(6) },
      ],
      targetClaims: [
        {
          claim: { namespace: 'recovery', name: 'shared' },
          capacityBytes: '20',
          source: source(9),
        },
      ],
      restorePlan: { kind: 'explicit', selectedClaims: [sharedTarget], source: source(7) },
    });
    expect(result.assessments.map((item) => item.status)).toEqual(['fits', 'fits']);
  });

  it('distinguishes absent capture evidence from an unverified mapping', () => {
    expect(
      setup({ capture: { kind: 'not-captured', source: source(1), volumes: [] } }).assessments[0]!
        .status,
    ).toBe('missing-source-data');
    expect(setup({ mappings: [] }).assessments[0]!.status).toBe('unverified-mapping');
  });

  it('keeps conflicting target identities unverified', () => {
    const result = setup({
      mappings: [
        { sourceVolume: volume(), targetClaim: target('prod', 'target-data'), source: source(5) },
        { sourceVolume: volume(), targetClaim: target('recovery', 'other'), source: source(6) },
      ],
    });
    expect(result.assessments[0]!.status).toBe('conflicting-target-identity');
    expect(result.mismatches).toEqual([]);
  });

  it('requires explicit target selection and retains all source references', () => {
    const result = setup({ restorePlan: { kind: 'unknown', source: source(7) } });
    expect(result.assessments[0]!.status).toBe('unverified-mapping');
    expect(result.assessments[0]!.sources.map((item) => item.line)).toEqual([1, 2, 5, 7, 9]);
    expect(result.evidenceLevel).toBe('model_inferred');
  });
});
