import { describe, expect, it } from 'vitest';
import { selectRestoreTimepointAttemptEvidence } from '../src/restore-timepoint-attempt-selection.js';
import { normalizeRestoreDrillTimepoints } from '../src/restore-drill-timepoints.js';

const scope = { installationId: 41, repositoryId: 52, headSha: 'a'.repeat(40) };
const finding = {
  fingerprint: 'restore-rto',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};
const target = 'primary-db';
const observation = (overrides: Record<string, unknown> = {}) => ({
  ...scope,
  drillId: 'nightly',
  recoveryTarget: target,
  fingerprint: finding.fingerprint,
  tier: 1 as const,
  status: 'completed' as const,
  source: 'test' as const,
  startedAt: '2027-01-01T00:00:00.000Z',
  serviceRestoredAt: '2027-01-01T00:05:01.000Z',
  recoveryReferenceAt: '2027-01-01T00:10:00.000Z',
  latestRecoveredDataAt: '2027-01-01T00:09:00.000Z',
  isolationAttestation: {
    verified: true,
    drillId: 'nightly',
    recoveryTarget: target,
    fingerprint: finding.fingerprint,
    headSha: scope.headSha,
  },
  ...overrides,
});
const evidence = (complete = true) => ({
  scope,
  complete,
  recoveryTarget: target,
  finding,
  objective: { rto: { value: 300, unit: 's' as const } },
  drills: [],
});
const attempt = (attemptId: string, value = observation()) => ({
  drillId: 'nightly',
  attemptId,
  observation: value,
});
const base = {
  trustedDrillIds: ['nightly'],
  selectedAttempts: { rto: { drillId: 'nightly', attemptId: 'retry' } },
  attempts: [attempt('retry')],
};

describe('selectRestoreTimepointAttemptEvidence', () => {
  it('selects a successful retry after an older attempt exceeded the objective', () => {
    const result = selectRestoreTimepointAttemptEvidence({
      ...base,
      evidence: evidence(),
      attempts: [
        attempt('first', observation({ serviceRestoredAt: '2027-01-01T00:06:00.000Z' })),
        attempt('retry', observation({ serviceRestoredAt: '2027-01-01T00:04:00.000Z' })),
      ],
    });
    expect(result.evaluations).toHaveLength(1);
    expect(result.evaluations[0]).toMatchObject({
      drillId: 'nightly',
      elapsedRestoreTimeMs: 240_000,
      rto: 'met',
    });
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.unresolvedObjectives).toEqual([]);
  });

  it('does not fill a selected attempt missing an endpoint from an older attempt', () => {
    const result = selectRestoreTimepointAttemptEvidence({
      ...base,
      evidence: evidence(),
      attempts: [
        attempt('first', observation()),
        attempt('retry', observation({ serviceRestoredAt: null })),
      ],
    });
    expect(result.evaluations[0]).toMatchObject({ elapsedRestoreTimeMs: null, rto: 'unavailable' });
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('leaves conflicting duplicates unresolved', () => {
    const result = selectRestoreTimepointAttemptEvidence({
      ...base,
      evidence: evidence(),
      attempts: [
        attempt('retry'),
        attempt('retry', observation({ serviceRestoredAt: '2027-01-01T00:04:00.000Z' })),
      ],
    });
    expect(result.unresolvedObjectives).toEqual(['rto']);
    expect(result.ciEvidence).toBe('unknown');
    expect(result.text).toBe('CI evidence availability is unknown.');
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('leaves a mismatched head unresolved', () => {
    const result = selectRestoreTimepointAttemptEvidence({
      ...base,
      evidence: evidence(),
      attempts: [attempt('retry', observation({ headSha: 'b'.repeat(40) }))],
    });
    expect(result.unresolvedObjectives).toEqual(['rto']);
    expect(result.ciEvidence).toBe('unknown');
  });

  it('does not reproduce a measurement without verified isolation', () => {
    const result = selectRestoreTimepointAttemptEvidence({
      ...base,
      evidence: evidence(),
      attempts: [
        attempt(
          'retry',
          observation({
            isolationAttestation: { ...observation().isolationAttestation, verified: false },
          }),
        ),
      ],
    });
    expect(result.evaluations[0]?.reproduced).toBe(false);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('treats an exact objective boundary as met', () => {
    const result = selectRestoreTimepointAttemptEvidence({
      ...base,
      evidence: evidence(),
      attempts: [attempt('retry', observation({ serviceRestoredAt: '2027-01-01T00:05:00.000Z' }))],
    });
    expect(result.evaluations[0]).toMatchObject({
      elapsedRestoreTimeMs: 300_000,
      rto: 'met',
      reproduced: false,
    });
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('distinguishes a complete empty snapshot from unresolved incomplete evidence', () => {
    const empty = normalizeRestoreDrillTimepoints({
      scope,
      complete: true,
      recoveryTarget: target,
      finding,
      objective: { rto: { value: 300, unit: 's' } },
      drills: [],
    });
    expect(empty.ciEvidence).toBe('none');
    expect(empty.text).toBe('No CI evidence is available.');
    expect(empty.evidenceLevel).toBe('model_inferred');
    const incomplete = selectRestoreTimepointAttemptEvidence({
      ...base,
      evidence: evidence(false),
      trustedDrillIds: ['nightly'],
      attempts: [attempt('retry')],
    });
    expect(incomplete.ciEvidence).toBe('unknown');
    expect(incomplete.text).toBe('CI evidence availability is unknown.');
    expect(incomplete.evidenceLevel).toBe('model_inferred');
  });
});
