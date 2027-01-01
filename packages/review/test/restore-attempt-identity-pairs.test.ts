import { describe, expect, it } from 'vitest';
import { selectRestoreDrillAttemptEvidence } from '../src/restore-drill-attempts.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const target = 'primary-db';
const finding = {
  fingerprint: 'backup-rto',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};

// Both pairs collapse to the same string when joined with "\0": "drill\0a\0retry".
const pairA = { drillId: 'drill\0a', attemptId: 'retry' };
const pairB = { drillId: 'drill', attemptId: 'a\0retry' };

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
  rto?: { value: number; unit: 'ms' | 's' };
  rpo?: { value: number; unit: 'ms' | 's' };
}) => ({
  scope,
  complete: true,
  recoveryTarget: target,
  finding,
  objective,
  measurements: [],
});

const attempt = (identity: { drillId: string; attemptId: string }, value = measurement()) => ({
  drillId: identity.drillId,
  attemptId: identity.attemptId,
  measurement: value,
});

describe('selectRestoreDrillAttemptEvidence identity pairs', () => {
  it('keeps an absent selected attempt unresolved when only another pair with the same joined key is present', () => {
    const missingA = selectRestoreDrillAttemptEvidence({
      evidence: evidence({ rto: { value: 300, unit: 's' } }),
      authorizedDrillIds: [pairA.drillId, pairB.drillId],
      selectedAttempts: { rto: pairA },
      attempts: [attempt(pairB, measurement({ elapsedRestoreTime: { value: 301, unit: 's' } }))],
    });
    expect(missingA.unresolvedObjectives).toEqual(['rto']);
    expect(missingA.ciEvidence).toBe('unknown');
    expect(missingA.evidenceLevel).toBe('model_inferred');
    expect(missingA.evaluations).toEqual([]);

    const missingB = selectRestoreDrillAttemptEvidence({
      evidence: evidence({ rpo: { value: 60, unit: 's' } }),
      authorizedDrillIds: [pairA.drillId, pairB.drillId],
      selectedAttempts: { rpo: pairB },
      attempts: [attempt(pairA, measurement({ dataLossDuration: { value: 61, unit: 's' } }))],
    });
    expect(missingB.unresolvedObjectives).toEqual(['rpo']);
    expect(missingB.ciEvidence).toBe('unknown');
    expect(missingB.evidenceLevel).toBe('model_inferred');
    expect(missingB.evaluations).toEqual([]);
  });

  it('lets valid observations for colliding pairs coexist without false conflicts', () => {
    const resultA = selectRestoreDrillAttemptEvidence({
      evidence: evidence({ rto: { value: 300, unit: 's' } }),
      authorizedDrillIds: [pairA.drillId, pairB.drillId],
      selectedAttempts: { rto: pairA },
      attempts: [
        attempt(pairA, measurement({ elapsedRestoreTime: { value: 250, unit: 's' } })),
        attempt(pairB, measurement({ elapsedRestoreTime: { value: 900, unit: 's' } })),
      ],
    });
    expect(resultA.unresolvedObjectives).toEqual([]);
    expect(resultA.ciEvidence).toBe('available');
    expect(resultA.evidenceLevel).toBe('model_inferred');
    expect(resultA.evaluations.map(({ rto, rpo }) => [rto, rpo])).toEqual([['met', 'unavailable']]);

    const resultB = selectRestoreDrillAttemptEvidence({
      evidence: evidence({ rto: { value: 300, unit: 's' } }),
      authorizedDrillIds: [pairA.drillId, pairB.drillId],
      selectedAttempts: { rto: pairB },
      attempts: [
        attempt(pairA, measurement({ elapsedRestoreTime: { value: 250, unit: 's' } })),
        attempt(pairB, measurement({ elapsedRestoreTime: { value: 900, unit: 's' } })),
      ],
    });
    expect(resultB.unresolvedObjectives).toEqual([]);
    expect(resultB.ciEvidence).toBe('available');
    expect(resultB.evidenceLevel).toBe('test_reproduced');
    expect(resultB.evaluations.map(({ rto, rpo }) => [rto, rpo])).toEqual([
      ['exceeded', 'unavailable'],
    ]);
  });

  it('supports separate RTO and RPO selections across colliding pairs and is order-independent', () => {
    const input = {
      evidence: evidence({
        rto: { value: 300_000, unit: 'ms' as const },
        rpo: { value: 60, unit: 's' as const },
      }),
      authorizedDrillIds: [pairA.drillId, pairB.drillId],
      selectedAttempts: { rto: pairA, rpo: pairB },
      attempts: [
        attempt(
          pairA,
          measurement({
            elapsedRestoreTime: { value: 300, unit: 's' },
            dataLossDuration: { value: 999, unit: 's' },
          }),
        ),
        attempt(
          pairB,
          measurement({
            elapsedRestoreTime: { value: 999, unit: 's' },
            dataLossDuration: { value: 60_001, unit: 'ms' },
          }),
        ),
      ],
    };

    const forward = selectRestoreDrillAttemptEvidence(input);
    const reversed = selectRestoreDrillAttemptEvidence({
      ...input,
      attempts: [...input.attempts].reverse(),
    });

    expect(forward).toEqual(reversed);
    expect(forward.unresolvedObjectives).toEqual([]);
    expect(forward.ciEvidence).toBe('available');
    expect(forward.evidenceLevel).toBe('test_reproduced');
    expect(forward.evaluations.map(({ rto, rpo }) => [rto, rpo])).toEqual([
      ['met', 'unavailable'],
      ['unavailable', 'exceeded'],
    ]);
  });

  it('collapses identical retries and isolates contradictory duplicates to their own pair', () => {
    const retryA = attempt(pairA, measurement({ elapsedRestoreTime: { value: 200, unit: 's' } }));
    const validB = attempt(pairB, measurement({ dataLossDuration: { value: 61, unit: 's' } }));

    const identical = selectRestoreDrillAttemptEvidence({
      evidence: evidence({
        rto: { value: 300, unit: 's' },
        rpo: { value: 60, unit: 's' },
      }),
      authorizedDrillIds: [pairA.drillId, pairB.drillId],
      selectedAttempts: { rto: pairA, rpo: pairB },
      attempts: [retryA, validB, structuredClone(retryA)],
    });
    expect(identical.unresolvedObjectives).toEqual([]);
    expect(identical.ciEvidence).toBe('available');
    expect(identical.evidenceLevel).toBe('test_reproduced');
    expect(identical.evaluations.map(({ rto, rpo }) => [rto, rpo])).toEqual([
      ['met', 'unavailable'],
      ['unavailable', 'exceeded'],
    ]);

    const contradictory = selectRestoreDrillAttemptEvidence({
      evidence: evidence({
        rto: { value: 300, unit: 's' },
        rpo: { value: 60, unit: 's' },
      }),
      authorizedDrillIds: [pairA.drillId, pairB.drillId],
      selectedAttempts: { rto: pairA, rpo: pairB },
      attempts: [
        retryA,
        validB,
        attempt(pairA, measurement({ elapsedRestoreTime: { value: 450, unit: 's' } })),
      ],
    });
    expect(contradictory.unresolvedObjectives).toEqual(['rto']);
    expect(contradictory.ciEvidence).toBe('unknown');
    expect(contradictory.evidenceLevel).toBe('model_inferred');
    expect(contradictory.evaluations.map(({ rto, rpo }) => [rto, rpo])).toEqual([
      ['unavailable', 'exceeded'],
    ]);
  });

  it('preserves authorization boundaries across colliding drill IDs', () => {
    const result = selectRestoreDrillAttemptEvidence({
      evidence: evidence({
        rto: { value: 300, unit: 's' },
        rpo: { value: 60, unit: 's' },
      }),
      authorizedDrillIds: [pairB.drillId],
      selectedAttempts: { rto: pairA, rpo: pairB },
      attempts: [
        attempt(pairA, measurement({ elapsedRestoreTime: { value: 301, unit: 's' } })),
        attempt(pairB, measurement({ dataLossDuration: { value: 50, unit: 's' } })),
      ],
    });
    expect(result.unresolvedObjectives).toEqual(['rto']);
    expect(result.ciEvidence).toBe('unknown');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.evaluations.map(({ rto, rpo }) => [rto, rpo])).toEqual([['unavailable', 'met']]);
  });
});
