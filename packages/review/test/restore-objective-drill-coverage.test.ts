import { describe, expect, it } from 'vitest';
import { evaluateRestoreObjectiveDrillCoverage } from '../src/restore-objective-drill-coverage.js';

const scope = {
  installationId: 101,
  repositoryId: 202,
  headSha: 'a'.repeat(40),
};
const fingerprint = 'shared-recovery-finding';
const targets = [
  {
    recoveryTarget: 'primary-db',
    fingerprint,
    evidenceLevel: 'model_inferred' as const,
    objective: { rto: { value: 300, unit: 's' as const }, rpo: { value: 60, unit: 's' as const } },
  },
  {
    recoveryTarget: 'object-store',
    fingerprint,
    evidenceLevel: 'model_inferred' as const,
    objective: { rto: { value: 120, unit: 's' as const } },
  },
];
const measurement = (recoveryTarget: string, overrides: Record<string, unknown> = {}) => ({
  ...scope,
  recoveryTarget,
  fingerprint,
  tier: 1 as const,
  drillStatus: 'completed' as const,
  source: 'test' as const,
  attestedSource: 'test' as const,
  elapsedRestoreTime: { value: 301, unit: 's' as const },
  dataLossDuration: { value: 60, unit: 's' as const },
  ...overrides,
});

describe('evaluateRestoreObjectiveDrillCoverage', () => {
  it('keeps a missing sibling target unavailable even when another target breaches', () => {
    const result = evaluateRestoreObjectiveDrillCoverage({
      scope,
      complete: true,
      targets,
      measurements: [measurement('primary-db')],
    });

    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.targets[0]).toMatchObject({
      recoveryTarget: 'primary-db',
      evidenceLevel: 'test_reproduced',
      ciEvidence: 'available',
      evaluations: [{ rto: 'exceeded', rpo: 'met', reproduced: true }],
    });
    expect(result.targets[1]).toMatchObject({
      recoveryTarget: 'object-store',
      evidenceLevel: 'model_inferred',
      ciEvidence: 'none',
      evaluations: [],
    });
  });

  it('keeps shared fingerprints isolated by target and does not let an aborted drill replace completion', () => {
    const result = evaluateRestoreObjectiveDrillCoverage({
      scope,
      complete: true,
      targets,
      measurements: [
        measurement('primary-db', { drillStatus: 'aborted' }),
        measurement('object-store', {
          elapsedRestoreTime: { value: 120_001, unit: 's' },
          dataLossDuration: null,
        }),
      ],
    });

    expect(result.targets[0]?.evidenceLevel).toBe('model_inferred');
    expect(result.targets[0]?.evaluations[0]).toMatchObject({ reproduced: false });
    expect(result.targets[1]?.evidenceLevel).toBe('test_reproduced');
    expect(result.targets[1]?.evaluations[0]).toMatchObject({
      rto: 'exceeded',
      rpo: 'unavailable',
    });
  });

  it('compares mixed units and distinguishes an unavailable objective from a measured breach', () => {
    const result = evaluateRestoreObjectiveDrillCoverage({
      scope,
      complete: true,
      targets: [
        {
          recoveryTarget: 'primary-db',
          fingerprint,
          evidenceLevel: 'model_inferred',
          objective: { rto: { value: 300_000, unit: 'ms' }, rpo: { value: 60_000, unit: 'ms' } },
        },
      ],
      measurements: [
        measurement('primary-db', {
          elapsedRestoreTime: { value: 300, unit: 's' },
          dataLossDuration: null,
        }),
      ],
    });

    expect(result.targets[0]?.evaluations[0]).toMatchObject({ rto: 'met', rpo: 'unavailable' });
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('rejects duplicate roster targets and stale review scope', () => {
    expect(() =>
      evaluateRestoreObjectiveDrillCoverage({
        scope,
        complete: true,
        targets: [targets[0]!, targets[0]!],
        measurements: [],
      }),
    ).toThrow(/Duplicate recovery target/);

    expect(() =>
      evaluateRestoreObjectiveDrillCoverage({
        scope,
        reviewScope: { ...scope, headSha: 'b'.repeat(40) },
        complete: true,
        targets,
        measurements: [],
      }),
    ).toThrow(/scope mismatch/);

    expect(() =>
      evaluateRestoreObjectiveDrillCoverage({
        scope,
        complete: true,
        targets,
        measurements: [measurement('primary-db', { repositoryId: 999 })],
      }),
    ).toThrow(/scope mismatch/);
  });

  it('uses absent evidence wording and preserves stronger findings', () => {
    const absent = evaluateRestoreObjectiveDrillCoverage({
      scope,
      complete: true,
      targets,
      measurements: [],
    });
    expect(absent.ciEvidence).toBe('none');
    expect(absent.text).toBe('No CI evidence is available.');

    const preserved = evaluateRestoreObjectiveDrillCoverage({
      scope,
      complete: true,
      targets: [{ ...targets[0]!, evidenceLevel: 'runtime_verified' }],
      measurements: [measurement('primary-db')],
    });
    expect(preserved.evidenceLevel).toBe('runtime_verified');
    expect(preserved.targets[0]?.evidenceLevel).toBe('runtime_verified');
  });
});
