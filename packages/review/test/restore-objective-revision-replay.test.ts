import { describe, expect, it } from 'vitest';
import {
  replayRestoreObjectiveRevision,
  type RestoreObjectiveRevisionReplayInput,
} from '../src/restore-objective-revision-replay.js';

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

const baseDrill = {
  ...scope,
  drillId: 'drill-001',
  recoveryTarget: 'primary-postgres',
  fingerprint: finding.fingerprint,
  tier: 1 as const,
  status: 'completed' as const,
  source: 'test' as const,
  startedAt: '2026-04-01T10:00:00.000Z',
  serviceRestoredAt: '2026-04-01T10:05:00.000Z', // 300_000 ms
  recoveryReferenceAt: '2026-04-01T10:10:00.000Z',
  latestRecoveredDataAt: '2026-04-01T10:09:00.000Z', // 60_000 ms
  isolationAttestation: {
    verified: true,
    drillId: 'drill-001',
    recoveryTarget: 'primary-postgres',
    fingerprint: finding.fingerprint,
    headSha: scope.headSha,
  },
};

function makeInput(
  overrides: Partial<RestoreObjectiveRevisionReplayInput> = {},
): RestoreObjectiveRevisionReplayInput {
  return {
    scope,
    complete: true,
    recoveryTarget: 'primary-postgres',
    finding,
    baselineObjective: {
      rto: { value: 300, unit: 's' },
      rpo: { value: 60, unit: 's' },
    },
    proposedObjective: {
      rto: { value: 300_000, unit: 'ms' },
      rpo: { value: 60_000, unit: 'ms' },
    },
    drills: [baseDrill],
    ...overrides,
  };
}

describe('replayRestoreObjectiveRevision', () => {
  it('treats equivalent seconds and milliseconds at threshold equality as unchanged and met', () => {
    const result = replayRestoreObjectiveRevision(makeInput());

    expect(result.snapshot).toEqual({
      recoveryTarget: 'primary-postgres',
      fingerprint: finding.fingerprint,
      headSha: scope.headSha,
      complete: true,
    });
    expect(Object.isFrozen(result.snapshot)).toBe(true);
    expect(result.originalEvidence).toEqual({
      evidenceLevel: 'model_inferred',
      ciEvidence: 'available',
      text: 'CI evidence is available.',
    });
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.hypotheticalProposed.evidenceLevel).toBe('model_inferred');
    expect(result.summary).toEqual({
      drillCount: 1,
      changedDrillIds: [],
      changed: 0,
      unchanged: 2,
      added: 0,
      removed: 0,
      unavailable: 0,
    });
    expect(result.evaluations[0]).toMatchObject({
      drillId: 'drill-001',
      elapsedRestoreTimeMs: 300_000,
      dataLossDurationMs: 60_000,
      baselineReproduced: false,
      hypotheticalProposedReproduced: false,
      rto: {
        status: 'unchanged',
        baseline: 'met',
        proposed: 'met',
        baselineMs: 300_000,
        proposedMs: 300_000,
        changedDueToObjective: false,
      },
      rpo: {
        status: 'unchanged',
        baseline: 'met',
        proposed: 'met',
        baselineMs: 60_000,
        proposedMs: 60_000,
        changedDueToObjective: false,
      },
    });
  });

  it('shows exact threshold equality flips when tightened or relaxed by 1 ms', () => {
    const tightened = replayRestoreObjectiveRevision(
      makeInput({
        baselineObjective: { rto: { value: 300, unit: 's' }, rpo: { value: 60, unit: 's' } },
        proposedObjective: {
          rto: { value: 299_999, unit: 'ms' },
          rpo: { value: 60_000, unit: 'ms' },
        },
      }),
    );

    expect(tightened.evaluations[0]?.rto).toEqual({
      status: 'changed',
      baseline: 'met',
      proposed: 'exceeded',
      baselineMs: 300_000,
      proposedMs: 299_999,
      changedDueToObjective: true,
    });
    expect(tightened.evaluations[0]?.rpo.status).toBe('unchanged');
    // Original evidence outcome is retained; hypothetical verdict does not promote finding.
    expect(tightened.originalEvidence.evidenceLevel).toBe('model_inferred');
    expect(tightened.evidenceLevel).toBe('model_inferred');
    expect(tightened.hypotheticalProposed.evidenceLevel).toBe('test_reproduced');
    expect(tightened.evaluations[0]?.baselineReproduced).toBe(false);
    expect(tightened.evaluations[0]?.hypotheticalProposedReproduced).toBe(true);
    expect(tightened.summary.changedDrillIds).toEqual(['drill-001']);
    expect(tightened.summary.changed).toBe(1);
    expect(tightened.summary.unchanged).toBe(1);
  });

  it('reports one tightened and one relaxed limit on the same drill while retaining baseline evidence', () => {
    const result = replayRestoreObjectiveRevision(
      makeInput({
        baselineObjective: {
          rto: { value: 360, unit: 's' }, // met (300s <= 360s)
          rpo: { value: 45, unit: 's' }, // exceeded (60s > 45s)
        },
        proposedObjective: {
          rto: { value: 240_000, unit: 'ms' }, // exceeded (300s > 240s)
          rpo: { value: 90_000, unit: 'ms' }, // met (60s <= 90s)
        },
      }),
    );

    expect(result.evaluations[0]?.rto).toMatchObject({
      status: 'changed',
      baseline: 'met',
      proposed: 'exceeded',
      changedDueToObjective: true,
    });
    expect(result.evaluations[0]?.rpo).toMatchObject({
      status: 'changed',
      baseline: 'exceeded',
      proposed: 'met',
      changedDueToObjective: true,
    });
    expect(result.originalEvidence.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.hypotheticalProposed.evidenceLevel).toBe('test_reproduced');
    expect(result.summary.changed).toBe(2);
    expect(result.summary.unchanged).toBe(0);

    const relaxedOnly = replayRestoreObjectiveRevision(
      makeInput({
        baselineObjective: {
          rto: { value: 240, unit: 's' }, // exceeded
          rpo: { value: 60, unit: 's' }, // met
        },
        proposedObjective: {
          rto: { value: 300, unit: 's' }, // met
          rpo: { value: 60, unit: 's' }, // met
        },
      }),
    );
    expect(relaxedOnly.originalEvidence.evidenceLevel).toBe('test_reproduced');
    expect(relaxedOnly.evidenceLevel).toBe('test_reproduced');
    expect(relaxedOnly.hypotheticalProposed.evidenceLevel).toBe('model_inferred');
    expect(relaxedOnly.evaluations[0]?.rto).toMatchObject({
      status: 'changed',
      baseline: 'exceeded',
      proposed: 'met',
      changedDueToObjective: true,
    });
  });

  it('preserves added, removed and unavailable objectives separately', () => {
    const addedAndRemoved = replayRestoreObjectiveRevision(
      makeInput({
        baselineObjective: { rto: { value: 300, unit: 's' } },
        proposedObjective: { rpo: { value: 45, unit: 's' } },
      }),
    );

    expect(addedAndRemoved.evaluations[0]?.rto).toEqual({
      status: 'removed',
      baseline: 'met',
      proposed: 'unavailable',
      baselineMs: 300_000,
      proposedMs: null,
      changedDueToObjective: false,
    });
    expect(addedAndRemoved.evaluations[0]?.rpo).toEqual({
      status: 'added',
      baseline: 'unavailable',
      proposed: 'exceeded',
      baselineMs: null,
      proposedMs: 45_000,
      changedDueToObjective: false,
    });
    expect(addedAndRemoved.originalEvidence.evidenceLevel).toBe('model_inferred');
    expect(addedAndRemoved.evidenceLevel).toBe('model_inferred');
    expect(addedAndRemoved.hypotheticalProposed.evidenceLevel).toBe('test_reproduced');
    expect(addedAndRemoved.summary).toEqual({
      drillCount: 1,
      changedDrillIds: [],
      changed: 0,
      unchanged: 0,
      added: 1,
      removed: 1,
      unavailable: 0,
    });
  });

  it('keeps missing timepoints unavailable and does not promote findings', () => {
    const result = replayRestoreObjectiveRevision(
      makeInput({
        baselineObjective: {
          rto: { value: 360, unit: 's' },
          rpo: { value: 90, unit: 's' },
        },
        proposedObjective: {
          rto: { value: 120, unit: 's' },
          rpo: { value: 30, unit: 's' },
        },
        drills: [
          {
            ...baseDrill,
            serviceRestoredAt: null,
            latestRecoveredDataAt: null,
          },
        ],
      }),
    );

    expect(result.evaluations[0]?.rto).toEqual({
      status: 'unavailable',
      baseline: 'unavailable',
      proposed: 'unavailable',
      baselineMs: 360_000,
      proposedMs: 120_000,
      changedDueToObjective: false,
    });
    expect(result.evaluations[0]?.rpo).toEqual({
      status: 'unavailable',
      baseline: 'unavailable',
      proposed: 'unavailable',
      baselineMs: 90_000,
      proposedMs: 30_000,
      changedDueToObjective: false,
    });
    expect(result.originalEvidence.evidenceLevel).toBe('model_inferred');
    expect(result.hypotheticalProposed.evidenceLevel).toBe('model_inferred');
    expect(result.summary.unavailable).toBe(2);
    expect(result.summary.changed).toBe(0);
  });

  it('keeps unverified isolation from promoting even when a verdict changes', () => {
    const result = replayRestoreObjectiveRevision(
      makeInput({
        baselineObjective: { rto: { value: 360, unit: 's' } },
        proposedObjective: { rto: { value: 240, unit: 's' } },
        drills: [
          {
            ...baseDrill,
            isolationAttestation: {
              ...baseDrill.isolationAttestation,
              verified: false,
            },
          },
        ],
      }),
    );

    expect(result.evaluations[0]?.isolationAttested).toBe(false);
    expect(result.evaluations[0]?.rto).toMatchObject({
      status: 'changed',
      baseline: 'met',
      proposed: 'exceeded',
      changedDueToObjective: true,
    });
    expect(result.evaluations[0]?.baselineReproduced).toBe(false);
    expect(result.evaluations[0]?.hypotheticalProposedReproduced).toBe(false);
    expect(result.originalEvidence.evidenceLevel).toBe('model_inferred');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.hypotheticalProposed.evidenceLevel).toBe('model_inferred');
    expect(result.evaluations[0]?.rpo.status).toBe('unavailable');
  });

  it('handles incomplete runs and incomplete snapshots without promoting findings', () => {
    const incompleteDrill = replayRestoreObjectiveRevision(
      makeInput({
        baselineObjective: { rto: { value: 360, unit: 's' } },
        proposedObjective: { rto: { value: 240, unit: 's' } },
        drills: [
          {
            ...baseDrill,
            status: 'incomplete',
          },
        ],
      }),
    );

    expect(incompleteDrill.evaluations[0]?.status).toBe('incomplete');
    expect(incompleteDrill.evaluations[0]?.rto.status).toBe('changed');
    expect(incompleteDrill.evaluations[0]?.baselineReproduced).toBe(false);
    expect(incompleteDrill.evaluations[0]?.hypotheticalProposedReproduced).toBe(false);
    expect(incompleteDrill.originalEvidence.evidenceLevel).toBe('model_inferred');
    expect(incompleteDrill.hypotheticalProposed.evidenceLevel).toBe('model_inferred');

    const incompleteSnapshot = replayRestoreObjectiveRevision(
      makeInput({
        complete: false,
        baselineObjective: { rto: { value: 360, unit: 's' } },
        proposedObjective: { rto: { value: 240, unit: 's' } },
      }),
    );

    expect(incompleteSnapshot.snapshot.complete).toBe(false);
    expect(incompleteSnapshot.originalEvidence.ciEvidence).toBe('unknown');
    expect(incompleteSnapshot.hypotheticalProposed.ciEvidence).toBe('unknown');
    expect(incompleteSnapshot.originalEvidence.evidenceLevel).toBe('model_inferred');
    expect(incompleteSnapshot.evidenceLevel).toBe('model_inferred');
    expect(incompleteSnapshot.hypotheticalProposed.evidenceLevel).toBe('model_inferred');
  });

  it('rejects stale heads and unsafe duration overflow', () => {
    expect(() =>
      replayRestoreObjectiveRevision(
        makeInput({ finding: { ...finding, headSha: 'b'.repeat(40) } }),
      ),
    ).toThrow();
    expect(() =>
      replayRestoreObjectiveRevision(
        makeInput({ drills: [{ ...baseDrill, headSha: 'b'.repeat(40) }] }),
      ),
    ).toThrow();
    expect(() =>
      replayRestoreObjectiveRevision(
        makeInput({
          proposedObjective: { rto: { value: Number.MAX_SAFE_INTEGER, unit: 's' } },
        }),
      ),
    ).toThrow('Restore duration exceeds safe integer milliseconds');
  });

  it('isolates snapshot inputs from post-call mutations', () => {
    const input = makeInput();
    const result = replayRestoreObjectiveRevision(input);
    input.drills.push({ ...baseDrill, drillId: 'drill-extra' });
    input.finding.evidenceLevel = 'runtime_verified';

    expect(result.snapshot.recoveryTarget).toBe('primary-postgres');
    expect(result.evaluations).toHaveLength(1);
    expect(result.originalEvidence.evidenceLevel).toBe('model_inferred');
    expect(result.evidenceLevel).toBe('model_inferred');
  });
});
