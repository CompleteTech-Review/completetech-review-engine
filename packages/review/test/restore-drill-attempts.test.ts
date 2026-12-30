import { describe, expect, it } from 'vitest';
import { selectRestoreDrillAttemptEvidence } from '../src/restore-drill-attempts.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const finding = {
  fingerprint: 'backup-rto',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};
const target = 'primary-db';
const measurement = (overrides: Record<string, unknown> = {}) => ({
  ...scope,
  recoveryTarget: target,
  fingerprint: finding.fingerprint,
  tier: 1 as const,
  drillStatus: 'completed' as const,
  source: 'test' as const,
  attestedSource: 'test' as const,
  elapsedRestoreTime: { value: 301, unit: 's' as const },
  dataLossDuration: { value: 61, unit: 's' as const },
  ...overrides,
});
const evidence = (objective: {
  rto?: { value: number; unit: 's' };
  rpo?: { value: number; unit: 's' };
}) => ({
  scope,
  complete: true,
  recoveryTarget: target,
  finding,
  objective,
  measurements: [],
});
const attempt = (drillId: string, attemptId: string, value = measurement()) => ({
  drillId,
  attemptId,
  measurement: value,
});
const base = {
  authorizedDrillIds: ['nightly'],
  selectedAttempts: { rto: { drillId: 'nightly', attemptId: 'retry' } },
  attempts: [attempt('nightly', 'retry')],
};

describe('selectRestoreDrillAttemptEvidence', () => {
  it('uses the explicitly selected passing retry and ignores a stale failed observation', () => {
    const result = selectRestoreDrillAttemptEvidence({
      ...base,
      evidence: evidence({ rto: { value: 300, unit: 's' } }),
      attempts: [
        attempt(
          'nightly',
          'old',
          measurement({ drillStatus: 'failed', elapsedRestoreTime: { value: 900, unit: 's' } }),
        ),
        attempt('nightly', 'retry', measurement({ elapsedRestoreTime: { value: 250, unit: 's' } })),
      ],
    });
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.evaluations[0]?.rto).toBe('met');
    expect(result.unresolvedObjectives).toEqual([]);
  });

  it('is independent of observation order', () => {
    const input = {
      ...base,
      evidence: evidence({ rto: { value: 300, unit: 's' } }),
      attempts: [attempt('nightly', 'older'), attempt('nightly', 'retry')],
    };
    expect(selectRestoreDrillAttemptEvidence(input)).toEqual(
      selectRestoreDrillAttemptEvidence({ ...input, attempts: [...input.attempts].reverse() }),
    );
  });

  it('leaves a selected aborted rerun unresolved as evidence', () => {
    const result = selectRestoreDrillAttemptEvidence({
      ...base,
      evidence: evidence({ rto: { value: 300, unit: 's' } }),
      attempts: [attempt('nightly', 'retry', measurement({ drillStatus: 'aborted' }))],
    });
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.evaluations[0]?.reproduced).toBe(false);
  });

  it('does not use one attempt for both objectives and keeps each metric bound to its selection', () => {
    const result = selectRestoreDrillAttemptEvidence({
      authorizedDrillIds: ['rto-drill', 'rpo-drill'],
      evidence: evidence({ rto: { value: 300, unit: 's' }, rpo: { value: 60, unit: 's' } }),
      selectedAttempts: {
        rto: { drillId: 'rto-drill', attemptId: 'a' },
        rpo: { drillId: 'rpo-drill', attemptId: 'b' },
      },
      attempts: [
        attempt(
          'rto-drill',
          'a',
          measurement({
            elapsedRestoreTime: { value: 301, unit: 's' },
            dataLossDuration: { value: 1, unit: 's' },
          }),
        ),
        attempt(
          'rpo-drill',
          'b',
          measurement({
            elapsedRestoreTime: { value: 1, unit: 's' },
            dataLossDuration: { value: 61, unit: 's' },
          }),
        ),
      ],
    });
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evaluations.map(({ rto, rpo }) => [rto, rpo])).toEqual([
      ['exceeded', 'unavailable'],
      ['unavailable', 'exceeded'],
    ]);
  });

  it('marks missing, unauthorized, and conflicting selected records unresolved', () => {
    const missing = selectRestoreDrillAttemptEvidence({
      ...base,
      evidence: evidence({ rto: { value: 300, unit: 's' } }),
      attempts: [],
    });
    expect(missing.unresolvedObjectives).toEqual(['rto']);
    expect(missing.ciEvidence).toBe('unknown');

    const unauthorized = selectRestoreDrillAttemptEvidence({
      ...base,
      evidence: evidence({ rto: { value: 300, unit: 's' } }),
      authorizedDrillIds: [],
    });
    expect(unauthorized.unresolvedObjectives).toEqual(['rto']);

    const conflict = selectRestoreDrillAttemptEvidence({
      ...base,
      evidence: evidence({ rto: { value: 300, unit: 's' } }),
      attempts: [
        attempt('nightly', 'retry'),
        attempt('nightly', 'retry', measurement({ elapsedRestoreTime: { value: 1, unit: 's' } })),
      ],
    });
    expect(conflict.unresolvedObjectives).toEqual(['rto']);
    expect(conflict.ciEvidence).toBe('unknown');
  });

  it('treats identical duplicate records as harmless', () => {
    const duplicate = attempt('nightly', 'retry');
    const result = selectRestoreDrillAttemptEvidence({
      ...base,
      evidence: evidence({ rto: { value: 300, unit: 's' } }),
      attempts: [duplicate, structuredClone(duplicate)],
    });
    expect(result.unresolvedObjectives).toEqual([]);
    expect(result.evaluations).toHaveLength(1);
  });

  it('binds selected measurements to the recovery target and head, and rejects unattested runtime data', () => {
    const mixedTarget = selectRestoreDrillAttemptEvidence({
      ...base,
      evidence: evidence({ rto: { value: 300, unit: 's' } }),
      attempts: [attempt('nightly', 'retry', measurement({ recoveryTarget: 'secondary-db' }))],
    });
    expect(mixedTarget.evidenceLevel).toBe('model_inferred');
    expect(mixedTarget.evaluations[0]?.targetMatches).toBe(false);

    const wrongHead = selectRestoreDrillAttemptEvidence({
      ...base,
      evidence: evidence({ rto: { value: 300, unit: 's' } }),
      attempts: [attempt('nightly', 'retry', measurement({ headSha: 'b'.repeat(40) }))],
    });
    expect(wrongHead.unresolvedObjectives).toEqual(['rto']);

    const unattestedRuntime = selectRestoreDrillAttemptEvidence({
      ...base,
      evidence: evidence({ rto: { value: 300, unit: 's' } }),
      attempts: [
        attempt('nightly', 'retry', measurement({ source: 'runtime', attestedSource: null })),
      ],
    });
    expect(unattestedRuntime.evidenceLevel).toBe('model_inferred');
    expect(unattestedRuntime.evaluations[0]?.reproduced).toBe(false);
  });
});
