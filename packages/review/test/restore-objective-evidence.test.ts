import { describe, expect, it } from 'vitest';
import {
  normalizeRestoreObjectiveEvidence,
  type RestoreObjectiveEvidenceInput,
} from '../src/restore-objective-evidence.js';
import { recoveryGuardCiEvidenceText } from '../src/recovery-guard-evidence.js';

const scope = {
  installationId: 101,
  repositoryId: 202,
  headSha: 'a'.repeat(40),
};

const finding = {
  fingerprint: 'dr-backup-rto-gap',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};

const recoveryTarget = 'primary-postgres';

const objective = {
  rto: { value: 300, unit: 's' as const },
  rpo: { value: 60_000, unit: 'ms' as const },
};

const baseMeasurement = {
  ...scope,
  recoveryTarget,
  fingerprint: finding.fingerprint,
  tier: 1 as const,
  drillStatus: 'completed' as const,
  source: 'test' as const,
  attestedSource: 'test' as const,
  elapsedRestoreTime: { value: 300, unit: 's' as const },
  dataLossDuration: { value: 60_000, unit: 'ms' as const },
};

function makeInput(
  overrides: Partial<RestoreObjectiveEvidenceInput> = {},
): RestoreObjectiveEvidenceInput {
  return {
    scope,
    complete: true,
    recoveryTarget,
    finding,
    objective,
    measurements: [baseMeasurement],
    ...overrides,
  };
}

describe('normalizeRestoreObjectiveEvidence', () => {
  it('treats exact equality with RTO and RPO as met, not exceeded', () => {
    const result = normalizeRestoreObjectiveEvidence(makeInput());
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.ciEvidence).toBe('available');
    expect(result.text).toBe(recoveryGuardCiEvidenceText('available'));
    expect(result.evaluations).toEqual([
      {
        recoveryTarget,
        fingerprint: finding.fingerprint,
        drillStatus: 'completed',
        targetMatches: true,
        fingerprintMatches: true,
        sourceAttested: true,
        rto: 'met',
        rpo: 'met',
        reproduced: false,
      },
    ]);
  });

  it('compares exact integer units across seconds and milliseconds', () => {
    const equalCrossUnit = normalizeRestoreObjectiveEvidence(
      makeInput({
        measurements: [
          {
            ...baseMeasurement,
            elapsedRestoreTime: { value: 300_000, unit: 'ms' },
            dataLossDuration: { value: 60, unit: 's' },
          },
        ],
      }),
    );
    expect(equalCrossUnit.evidenceLevel).toBe('model_inferred');
    expect(equalCrossUnit.evaluations[0]?.rto).toBe('met');
    expect(equalCrossUnit.evaluations[0]?.rpo).toBe('met');

    const exceededByOneMs = normalizeRestoreObjectiveEvidence(
      makeInput({
        measurements: [
          {
            ...baseMeasurement,
            elapsedRestoreTime: { value: 300_001, unit: 'ms' },
            dataLossDuration: { value: 60, unit: 's' },
          },
        ],
      }),
    );
    expect(exceededByOneMs.evidenceLevel).toBe('test_reproduced');
    expect(exceededByOneMs.evaluations[0]?.rto).toBe('exceeded');
    expect(exceededByOneMs.evaluations[0]?.rpo).toBe('met');
  });

  it('raises evidence level on RTO or RPO exceedance only for attested completed drills', () => {
    const testRto = normalizeRestoreObjectiveEvidence(
      makeInput({
        objective: { rto: { value: 300, unit: 's' } },
        measurements: [
          {
            ...baseMeasurement,
            elapsedRestoreTime: { value: 301, unit: 's' },
            dataLossDuration: null,
          },
        ],
      }),
    );
    expect(testRto.evidenceLevel).toBe('test_reproduced');
    expect(testRto.evaluations[0]?.rto).toBe('exceeded');
    expect(testRto.evaluations[0]?.rpo).toBe('unavailable');

    const runtimeRpo = normalizeRestoreObjectiveEvidence(
      makeInput({
        objective: { rpo: { value: 60, unit: 's' } },
        measurements: [
          {
            ...baseMeasurement,
            tier: 2,
            source: 'runtime',
            attestedSource: 'runtime',
            elapsedRestoreTime: null,
            dataLossDuration: { value: 61, unit: 's' },
          },
        ],
      }),
    );
    expect(runtimeRpo.evidenceLevel).toBe('runtime_verified');
    expect(runtimeRpo.evaluations[0]?.rto).toBe('unavailable');
    expect(runtimeRpo.evaluations[0]?.rpo).toBe('exceeded');
  });

  it('preserves stronger existing evidence levels', () => {
    const result = normalizeRestoreObjectiveEvidence(
      makeInput({
        finding: { ...finding, evidenceLevel: 'runtime_verified' },
        measurements: [
          {
            ...baseMeasurement,
            elapsedRestoreTime: { value: 999, unit: 's' },
          },
        ],
      }),
    );
    expect(result.evidenceLevel).toBe('runtime_verified');
  });

  it('never compares elapsed restore time with RPO or data loss duration with RTO', () => {
    const onlyRpo = normalizeRestoreObjectiveEvidence(
      makeInput({
        objective: { rpo: { value: 60, unit: 's' } },
        measurements: [
          {
            ...baseMeasurement,
            elapsedRestoreTime: { value: 10_000, unit: 's' },
            dataLossDuration: { value: 60, unit: 's' },
          },
        ],
      }),
    );
    expect(onlyRpo.evidenceLevel).toBe('model_inferred');
    expect(onlyRpo.evaluations[0]?.rto).toBe('unavailable');
    expect(onlyRpo.evaluations[0]?.rpo).toBe('met');

    const onlyRto = normalizeRestoreObjectiveEvidence(
      makeInput({
        objective: { rto: { value: 300, unit: 's' } },
        measurements: [
          {
            ...baseMeasurement,
            elapsedRestoreTime: { value: 300, unit: 's' },
            dataLossDuration: { value: 10_000, unit: 's' },
          },
        ],
      }),
    );
    expect(onlyRto.evidenceLevel).toBe('model_inferred');
    expect(onlyRto.evaluations[0]?.rto).toBe('met');
    expect(onlyRto.evaluations[0]?.rpo).toBe('unavailable');
  });

  it('rejects a stale head or mismatched review, finding, or measurement scope', () => {
    const staleHead = 'b'.repeat(40);
    expect(() =>
      normalizeRestoreObjectiveEvidence(
        makeInput({
          finding: { ...finding, headSha: staleHead },
        }),
      ),
    ).toThrow();

    expect(() =>
      normalizeRestoreObjectiveEvidence(
        makeInput({
          reviewScope: { ...scope, headSha: staleHead },
        }),
      ),
    ).toThrow();

    for (const change of [
      { installationId: 999 },
      { repositoryId: 999 },
      { headSha: staleHead },
      { tier: 0 },
    ]) {
      expect(() =>
        normalizeRestoreObjectiveEvidence(
          makeInput({
            measurements: [{ ...baseMeasurement, ...change } as never],
          }),
        ),
      ).toThrow();
    }
  });

  it('does not treat another target or another fingerprint as reproduction', () => {
    const result = normalizeRestoreObjectiveEvidence(
      makeInput({
        measurements: [
          {
            ...baseMeasurement,
            recoveryTarget: 'analytics-replica',
            elapsedRestoreTime: { value: 999, unit: 's' },
          },
          {
            ...baseMeasurement,
            fingerprint: 'other-finding',
            elapsedRestoreTime: { value: 999, unit: 's' },
          },
        ],
      }),
    );
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.ciEvidence).toBe('available');
    expect(result.evaluations[0]).toMatchObject({
      targetMatches: false,
      reproduced: false,
    });
    expect(result.evaluations[1]).toMatchObject({
      fingerprintMatches: false,
      reproduced: false,
    });
  });

  it('does not raise evidence when measurements are unavailable or the drill is incomplete', () => {
    const result = normalizeRestoreObjectiveEvidence(
      makeInput({
        measurements: [
          {
            ...baseMeasurement,
            elapsedRestoreTime: null,
            dataLossDuration: undefined,
          },
          {
            ...baseMeasurement,
            drillStatus: 'incomplete',
            elapsedRestoreTime: { value: 999, unit: 's' },
          },
          {
            ...baseMeasurement,
            drillStatus: 'aborted',
            dataLossDuration: { value: 999_000, unit: 'ms' },
          },
        ],
      }),
    );
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.evaluations.every((item) => !item.reproduced)).toBe(true);
    expect(result.evaluations[0]?.rto).toBe('unavailable');
    expect(result.evaluations[0]?.rpo).toBe('unavailable');
  });

  it('prevents unattested or test observations from conferring runtime evidence', () => {
    const unattested = normalizeRestoreObjectiveEvidence(
      makeInput({
        measurements: [
          {
            ...baseMeasurement,
            source: 'runtime',
            attestedSource: null,
            elapsedRestoreTime: { value: 999, unit: 's' },
          },
        ],
      }),
    );
    expect(unattested.evidenceLevel).toBe('model_inferred');
    expect(unattested.evaluations[0]?.sourceAttested).toBe(false);
    expect(unattested.evaluations[0]?.reproduced).toBe(false);

    const testClaimingRuntime = normalizeRestoreObjectiveEvidence(
      makeInput({
        measurements: [
          {
            ...baseMeasurement,
            source: 'test',
            attestedSource: 'runtime',
            elapsedRestoreTime: { value: 999, unit: 's' },
          },
        ],
      }),
    );
    expect(testClaimingRuntime.evidenceLevel).toBe('model_inferred');
    expect(testClaimingRuntime.evaluations[0]?.sourceAttested).toBe(false);
    expect(testClaimingRuntime.evaluations[0]?.reproduced).toBe(false);

    const runtimeAttestedAsTest = normalizeRestoreObjectiveEvidence(
      makeInput({
        measurements: [
          {
            ...baseMeasurement,
            source: 'runtime',
            attestedSource: 'test',
            elapsedRestoreTime: { value: 999, unit: 's' },
          },
        ],
      }),
    );
    expect(runtimeAttestedAsTest.evidenceLevel).toBe('model_inferred');
    expect(runtimeAttestedAsTest.evaluations[0]?.sourceAttested).toBe(false);
    expect(runtimeAttestedAsTest.evaluations[0]?.reproduced).toBe(false);

    const attestedTest = normalizeRestoreObjectiveEvidence(
      makeInput({
        measurements: [
          {
            ...baseMeasurement,
            source: 'test',
            attestedSource: 'test',
            elapsedRestoreTime: { value: 999, unit: 's' },
          },
        ],
      }),
    );
    expect(attestedTest.evidenceLevel).toBe('test_reproduced');
  });

  it('reuses RecoveryGuard projection and wording for empty and incomplete snapshots', () => {
    const empty = normalizeRestoreObjectiveEvidence(
      makeInput({
        complete: true,
        measurements: [],
      }),
    );
    expect(empty.evidenceLevel).toBe('model_inferred');
    expect(empty.ciEvidence).toBe('none');
    expect(empty.text).toBe('No CI evidence is available.');
    expect(empty.text).toBe(recoveryGuardCiEvidenceText('none'));

    const incomplete = normalizeRestoreObjectiveEvidence(
      makeInput({
        complete: false,
        measurements: [
          {
            ...baseMeasurement,
            elapsedRestoreTime: { value: 999, unit: 's' },
          },
        ],
      }),
    );
    expect(incomplete.evidenceLevel).toBe('model_inferred');
    expect(incomplete.ciEvidence).toBe('unknown');
    expect(incomplete.text).toBe('CI evidence availability is unknown.');
    expect(incomplete.text).toBe(recoveryGuardCiEvidenceText('unknown'));
  });

  it('rejects missing objectives, non-integer durations, negative values, and unit overflow', () => {
    expect(() =>
      normalizeRestoreObjectiveEvidence(
        makeInput({
          objective: {} as never,
        }),
      ),
    ).toThrow();

    expect(() =>
      normalizeRestoreObjectiveEvidence(
        makeInput({
          objective: { rto: { value: 12.5, unit: 's' } },
        }),
      ),
    ).toThrow();

    expect(() =>
      normalizeRestoreObjectiveEvidence(
        makeInput({
          objective: { rpo: { value: -1, unit: 'ms' } },
        }),
      ),
    ).toThrow();

    expect(() =>
      normalizeRestoreObjectiveEvidence(
        makeInput({
          objective: { rto: { value: Number.MAX_SAFE_INTEGER, unit: 's' } },
        }),
      ),
    ).toThrow();
  });
});
