import { describe, expect, it } from 'vitest';
import {
  normalizeRestoreDrillTimepoints,
  type RestoreDrillTimepointsInput,
} from '../src/restore-drill-timepoints.js';

const scope = {
  installationId: 101,
  repositoryId: 202,
  headSha: 'a'.repeat(40),
};

const fingerprint = 'dr-backup-rto-gap';
const attestation = {
  verified: true,
  drillId: 'drill-precision',
  recoveryTarget: 'primary-postgres',
  fingerprint,
  headSha: scope.headSha,
};

const drill = {
  ...scope,
  drillId: 'drill-precision',
  recoveryTarget: 'primary-postgres',
  fingerprint,
  tier: 1 as const,
  status: 'completed' as const,
  source: 'test' as const,
  startedAt: '2026-04-01T10:00:00.000Z',
  serviceRestoredAt: '2026-04-01T10:00:00.001Z',
  latestRecoveredDataAt: '2026-04-01T10:00:00.000Z',
  recoveryReferenceAt: '2026-04-01T10:00:00.001Z',
  isolationAttestation: attestation,
};

function makeInput(
  overrides: Partial<RestoreDrillTimepointsInput> = {},
): RestoreDrillTimepointsInput {
  return {
    scope,
    complete: true,
    recoveryTarget: 'primary-postgres',
    finding: { fingerprint, headSha: scope.headSha, evidenceLevel: 'model_inferred' },
    objective: { rto: { value: 0, unit: 'ms' }, rpo: { value: 0, unit: 'ms' } },
    drills: [drill],
    ...overrides,
  };
}

describe('restore timepoint millisecond precision', () => {
  it('allows fractional trailing zeroes and compares equivalent timezone offsets', () => {
    const result = normalizeRestoreDrillTimepoints(
      makeInput({
        objective: { rto: { value: 1, unit: 'ms' }, rpo: { value: 1, unit: 'ms' } },
        drills: [
          {
            ...drill,
            startedAt: '2026-04-01T10:00:00.001000+00:00',
            serviceRestoredAt: '2026-04-01T12:00:00.002000+02:00',
            latestRecoveredDataAt: '2026-04-01T10:00:00.001000Z',
            recoveryReferenceAt: '2026-04-01T12:00:00.002000+02:00',
          },
        ],
      }),
    );
    expect(result.evaluations[0]).toMatchObject({
      elapsedRestoreTimeMs: 1,
      dataLossDurationMs: 1,
      rto: 'met',
      rpo: 'met',
      reproduced: false,
    });
  });

  it('marks only the affected measurement unavailable when a timestamp has unsupported precision', () => {
    const rtoUnsupported = normalizeRestoreDrillTimepoints(
      makeInput({
        drills: [
          {
            ...drill,
            startedAt: '2026-04-01T10:00:00.0009Z',
            serviceRestoredAt: '2026-04-01T10:00:00.0010Z',
          },
        ],
      }),
    );
    expect(rtoUnsupported.evaluations[0]).toMatchObject({
      elapsedRestoreTimeMs: null,
      dataLossDurationMs: 1,
      rto: 'unavailable',
      rpo: 'exceeded',
      reproduced: true,
    });
    expect(rtoUnsupported.evidenceLevel).toBe('test_reproduced');

    const rpoUnsupported = normalizeRestoreDrillTimepoints(
      makeInput({
        drills: [
          {
            ...drill,
            latestRecoveredDataAt: '2026-04-01T10:00:00.0009Z',
            recoveryReferenceAt: '2026-04-01T10:00:00.0010Z',
          },
        ],
      }),
    );
    expect(rpoUnsupported.evaluations[0]).toMatchObject({
      elapsedRestoreTimeMs: 1,
      dataLossDurationMs: null,
      rto: 'exceeded',
      rpo: 'unavailable',
      reproduced: true,
    });
    expect(rpoUnsupported.evidenceLevel).toBe('test_reproduced');
  });

  it('does not let Date.parse truncation turn a submillisecond reversal into zero', () => {
    const result = normalizeRestoreDrillTimepoints(
      makeInput({
        drills: [
          {
            ...drill,
            startedAt: '2026-04-01T10:00:00.0009Z',
            serviceRestoredAt: '2026-04-01T10:00:00.0001Z',
          },
        ],
      }),
    );
    expect(result.evaluations[0]).toMatchObject({
      elapsedRestoreTimeMs: null,
      rto: 'unavailable',
      reproduced: true,
    });
    expect(result.evidenceLevel).toBe('test_reproduced');
  });

  it('preserves equality, missing values, independent objectives, and the evidence boundary', () => {
    const equal = normalizeRestoreDrillTimepoints(
      makeInput({ objective: { rto: { value: 1, unit: 'ms' }, rpo: { value: 1, unit: 'ms' } } }),
    );
    expect(equal.evaluations[0]).toMatchObject({ rto: 'met', rpo: 'met', reproduced: false });
    expect(equal.evidenceLevel).toBe('model_inferred');

    const missingRto = normalizeRestoreDrillTimepoints(
      makeInput({ drills: [{ ...drill, serviceRestoredAt: null }] }),
    );
    expect(missingRto.evaluations[0]).toMatchObject({
      rto: 'unavailable',
      rpo: 'exceeded',
      reproduced: true,
    });

    const unsupportedOnly = normalizeRestoreDrillTimepoints(
      makeInput({
        drills: [
          {
            ...drill,
            startedAt: '2026-04-01T10:00:00.0009Z',
            serviceRestoredAt: '2026-04-01T10:00:00.0010Z',
            latestRecoveredDataAt: '2026-04-01T10:00:00.0009Z',
            recoveryReferenceAt: '2026-04-01T10:00:00.0010Z',
          },
        ],
      }),
    );
    expect(unsupportedOnly.evaluations[0]?.reproduced).toBe(false);
    expect(unsupportedOnly.evidenceLevel).toBe('model_inferred');

    const noObjective = normalizeRestoreDrillTimepoints(
      makeInput({ objective: { rto: { value: 0, unit: 'ms' } } }),
    );
    expect(noObjective.evaluations[0]).toMatchObject({ rto: 'exceeded', rpo: 'unavailable' });
  });

  it('requires matching isolation checks for evidence promotion with a supported exceeded measurement', () => {
    const result = normalizeRestoreDrillTimepoints(
      makeInput({
        drills: [
          {
            ...drill,
            isolationAttestation: { ...attestation, verified: false },
          },
        ],
      }),
    );
    expect(result.evaluations[0]).toMatchObject({ rto: 'exceeded', reproduced: false });
    expect(result.evidenceLevel).toBe('model_inferred');
  });
});
