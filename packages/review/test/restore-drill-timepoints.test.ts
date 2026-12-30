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
  serviceRestoredAt: '2026-04-01T10:05:00.000Z',
  recoveryReferenceAt: '2026-04-01T10:10:00.000Z',
  latestRecoveredDataAt: '2026-04-01T10:09:00.000Z',
  isolationAttestation: {
    verified: true,
    drillId: 'drill-001',
    recoveryTarget: 'primary-postgres',
    fingerprint: finding.fingerprint,
    headSha: scope.headSha,
  },
};

function makeInput(
  overrides: Partial<RestoreDrillTimepointsInput> = {},
): RestoreDrillTimepointsInput {
  return {
    scope,
    complete: true,
    recoveryTarget: 'primary-postgres',
    finding,
    objective: {
      rto: { value: 300, unit: 's' },
      rpo: { value: 60, unit: 's' },
    },
    drills: [baseDrill],
    ...overrides,
  };
}

describe('normalizeRestoreDrillTimepoints', () => {
  it('derives restore and data loss durations from their separate timestamp pairs', () => {
    const result = normalizeRestoreDrillTimepoints(makeInput());
    expect(result.evaluations[0]).toMatchObject({
      elapsedRestoreTimeMs: 300_000,
      dataLossDurationMs: 60_000,
      rto: 'met',
      rpo: 'met',
      reproduced: false,
    });
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('accepts zero data loss and raises evidence only when a matching completed drill exceeds an objective', () => {
    const result = normalizeRestoreDrillTimepoints(
      makeInput({
        drills: [
          {
            ...baseDrill,
            serviceRestoredAt: baseDrill.startedAt,
            latestRecoveredDataAt: baseDrill.recoveryReferenceAt,
          },
        ],
      }),
    );
    expect(result.evaluations[0]).toMatchObject({
      elapsedRestoreTimeMs: 0,
      dataLossDurationMs: 0,
      rto: 'met',
      rpo: 'met',
    });
    expect(result.evidenceLevel).toBe('model_inferred');

    const exceeded = normalizeRestoreDrillTimepoints(
      makeInput({
        drills: [
          {
            ...baseDrill,
            serviceRestoredAt: '2026-04-01T10:05:00.001Z',
            isolationAttestation: {
              ...baseDrill.isolationAttestation,
              verified: true,
            },
          },
        ],
      }),
    );
    expect(exceeded.evaluations[0]?.rto).toBe('exceeded');
    expect(exceeded.evidenceLevel).toBe('test_reproduced');
  });

  it('keeps missing and reversed timestamp pairs unavailable', () => {
    const result = normalizeRestoreDrillTimepoints(
      makeInput({
        drills: [
          {
            ...baseDrill,
            serviceRestoredAt: '2026-04-01T09:59:59.999Z',
            latestRecoveredDataAt: null,
          },
        ],
      }),
    );
    expect(result.evaluations[0]).toMatchObject({
      elapsedRestoreTimeMs: null,
      dataLossDurationMs: null,
      rto: 'unavailable',
      rpo: 'unavailable',
      reproduced: false,
    });
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('does not combine timestamps from different drill identities', () => {
    const result = normalizeRestoreDrillTimepoints(
      makeInput({
        drills: [
          {
            ...baseDrill,
            drillId: 'drill-other',
            serviceRestoredAt: '2026-04-01T10:06:00.000Z',
          },
          {
            ...baseDrill,
            drillId: 'drill-001',
            serviceRestoredAt: null,
          },
        ],
      }),
    );
    expect(result.evaluations.every((item) => !item.reproduced)).toBe(true);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('requires an independently verified isolation attestation bound to the same drill and finding context', () => {
    for (const isolationAttestation of [
      null,
      { ...baseDrill.isolationAttestation, verified: false },
      { ...baseDrill.isolationAttestation, drillId: 'other-drill' },
      { ...baseDrill.isolationAttestation, recoveryTarget: 'other-target' },
      { ...baseDrill.isolationAttestation, fingerprint: 'other-finding' },
    ]) {
      const result = normalizeRestoreDrillTimepoints(
        makeInput({
          drills: [
            {
              ...baseDrill,
              serviceRestoredAt: '2026-04-01T10:06:00.000Z',
              isolationAttestation,
            },
          ],
        }),
      );
      expect(result.evaluations[0]?.reproduced).toBe(false);
      expect(result.evidenceLevel).toBe('model_inferred');
    }
  });

  it('rejects a stale head and mismatched observation scope', () => {
    expect(() =>
      normalizeRestoreDrillTimepoints(
        makeInput({ finding: { ...finding, headSha: 'b'.repeat(40) } }),
      ),
    ).toThrow();
    expect(() =>
      normalizeRestoreDrillTimepoints(
        makeInput({ drills: [{ ...baseDrill, headSha: 'b'.repeat(40) }] }),
      ),
    ).toThrow();
  });

  it('preserves unknown CI state and does not raise evidence for incomplete snapshots', () => {
    const noCi = normalizeRestoreDrillTimepoints(makeInput({ complete: true, drills: [] }));
    expect(noCi.ciEvidence).toBe('none');
    expect(noCi.text).toBe('No CI evidence is available.');

    const incomplete = normalizeRestoreDrillTimepoints(
      makeInput({ complete: false, drills: [baseDrill] }),
    );
    expect(incomplete.ciEvidence).toBe('unknown');
    expect(incomplete.evidenceLevel).toBe('model_inferred');
  });

  it('does not let another drill, target, fingerprint, or unfinished evidence raise the level', () => {
    const result = normalizeRestoreDrillTimepoints(
      makeInput({
        drills: [
          {
            ...baseDrill,
            drillId: 'drill-other',
            recoveryTarget: 'other-target',
            fingerprint: 'other-finding',
            serviceRestoredAt: '2026-04-01T10:06:00.000Z',
            isolationAttestation: {
              ...baseDrill.isolationAttestation,
              drillId: 'drill-other',
              recoveryTarget: 'other-target',
              fingerprint: 'other-finding',
            },
          },
          {
            ...baseDrill,
            status: 'running',
            serviceRestoredAt: '2026-04-01T10:06:00.000Z',
          },
        ],
      }),
    );
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.evaluations.every((item) => !item.reproduced)).toBe(true);
  });
});
