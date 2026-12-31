import { describe, expect, it } from 'vitest';
import {
  normalizeRestoreDrillTimepoints,
  type RestoreDrillTimepointsInput,
} from '../src/restore-drill-timepoints.js';
import {
  normalizeRestoreObjectiveEvidence,
  type RestoreObjectiveEvidenceInput,
} from '../src/restore-objective-evidence.js';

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
  rpo: { value: 60, unit: 's' as const },
};
const start = '2026-04-01T10:00:00.000Z';
const reference = '2026-04-01T10:10:00.000Z';

interface PairedFixture {
  readonly name: string;
  readonly elapsedMs: number | null;
  readonly dataLossMs: number | null;
  readonly elapsedRestoreTime: { value: number; unit: 'ms' | 's' } | null;
  readonly dataLossDuration: { value: number; unit: 'ms' | 's' } | null;
  readonly isolationVerified?: boolean;
  readonly target?: string;
}

const fixtures: readonly PairedFixture[] = [
  {
    name: 'threshold equality',
    elapsedMs: 300_000,
    dataLossMs: 60_000,
    elapsedRestoreTime: { value: 300, unit: 's' },
    dataLossDuration: { value: 60_000, unit: 'ms' },
  },
  {
    name: 'one millisecond over RTO',
    elapsedMs: 300_001,
    dataLossMs: 60_000,
    elapsedRestoreTime: { value: 300_001, unit: 'ms' },
    dataLossDuration: { value: 60, unit: 's' },
  },
  {
    name: 'mixed units with both objectives met',
    elapsedMs: 299_000,
    dataLossMs: 59_000,
    elapsedRestoreTime: { value: 299, unit: 's' },
    dataLossDuration: { value: 59_000, unit: 'ms' },
  },
  {
    name: 'met RTO and exceeded RPO',
    elapsedMs: 299_000,
    dataLossMs: 60_001,
    elapsedRestoreTime: { value: 299_000, unit: 'ms' },
    dataLossDuration: { value: 60_001, unit: 'ms' },
  },
  {
    name: 'missing measurements',
    elapsedMs: null,
    dataLossMs: null,
    elapsedRestoreTime: null,
    dataLossDuration: null,
  },
  {
    name: 'unverified isolation claim',
    elapsedMs: 300_001,
    dataLossMs: 60_000,
    elapsedRestoreTime: { value: 300_001, unit: 'ms' },
    dataLossDuration: { value: 60, unit: 's' },
    isolationVerified: false,
  },
  {
    name: 'wrong recovery target',
    elapsedMs: 300_001,
    dataLossMs: 60_000,
    elapsedRestoreTime: { value: 300_001, unit: 'ms' },
    dataLossDuration: { value: 60, unit: 's' },
    target: 'analytics-replica',
  },
];

function timestampAfter(timestamp: string, durationMs: number | null): string | null {
  return durationMs === null ? null : new Date(Date.parse(timestamp) + durationMs).toISOString();
}

function makeObjectiveInput(fixture: PairedFixture): RestoreObjectiveEvidenceInput {
  return {
    scope,
    complete: true,
    recoveryTarget,
    finding,
    objective,
    measurements: [
      {
        ...scope,
        recoveryTarget: fixture.target ?? recoveryTarget,
        fingerprint: finding.fingerprint,
        tier: 1,
        drillStatus: 'completed',
        source: 'test',
        attestedSource: fixture.isolationVerified === false ? null : 'test',
        elapsedRestoreTime: fixture.elapsedRestoreTime,
        dataLossDuration: fixture.dataLossDuration,
      },
    ],
  };
}

function makeTimepointInput(fixture: PairedFixture): RestoreDrillTimepointsInput {
  const drillId = `paired-${fixture.name}`;
  const target = fixture.target ?? recoveryTarget;
  return {
    scope,
    complete: true,
    recoveryTarget,
    finding,
    objective,
    drills: [
      {
        ...scope,
        drillId,
        recoveryTarget: target,
        fingerprint: finding.fingerprint,
        tier: 1,
        status: 'completed',
        source: 'test',
        startedAt: start,
        serviceRestoredAt: timestampAfter(start, fixture.elapsedMs),
        latestRecoveredDataAt: timestampAfter(
          reference,
          fixture.dataLossMs === null ? null : -fixture.dataLossMs,
        ),
        recoveryReferenceAt: reference,
        isolationAttestation: {
          verified: fixture.isolationVerified ?? true,
          drillId,
          recoveryTarget: target,
          fingerprint: finding.fingerprint,
          headSha: scope.headSha,
        },
      },
    ],
  };
}

function comparison(
  measuredMs: number | null,
  thresholdMs: number,
): 'met' | 'exceeded' | 'unavailable' {
  if (measuredMs === null) return 'unavailable';
  return measuredMs > thresholdMs ? 'exceeded' : 'met';
}

describe('RecoveryGuard restore measurement agreement', () => {
  it.each(fixtures)('agrees for $name', (fixture) => {
    const explicit = normalizeRestoreObjectiveEvidence(makeObjectiveInput(fixture));
    const timepoints = normalizeRestoreDrillTimepoints(makeTimepointInput(fixture));
    const startMs = Date.parse(start);
    const referenceMs = Date.parse(reference);
    const expectedElapsedMs =
      fixture.elapsedMs === null
        ? null
        : Date.parse(timestampAfter(start, fixture.elapsedMs)!) - startMs;
    const expectedDataLossMs =
      fixture.dataLossMs === null
        ? null
        : referenceMs - Date.parse(timestampAfter(reference, -fixture.dataLossMs)!);
    const expectedRto = comparison(expectedElapsedMs, 300_000);
    const expectedRpo = comparison(expectedDataLossMs, 60_000);
    const shouldReproduce =
      fixture.isolationVerified !== false &&
      fixture.target === undefined &&
      (expectedRto === 'exceeded' || expectedRpo === 'exceeded');

    expect(expectedElapsedMs).toBe(fixture.elapsedMs);
    expect(expectedDataLossMs).toBe(fixture.dataLossMs);
    expect(explicit.evaluations[0]).toMatchObject({
      rto: expectedRto,
      rpo: expectedRpo,
      reproduced: shouldReproduce,
    });
    expect(timepoints.evaluations[0]).toMatchObject({
      elapsedRestoreTimeMs: expectedElapsedMs,
      dataLossDurationMs: expectedDataLossMs,
      rto: expectedRto,
      rpo: expectedRpo,
      reproduced: shouldReproduce,
    });
    expect(timepoints.evaluations[0]?.rto).toBe(explicit.evaluations[0]?.rto);
    expect(timepoints.evaluations[0]?.rpo).toBe(explicit.evaluations[0]?.rpo);
    expect(timepoints.evidenceLevel).toBe(explicit.evidenceLevel);
  });

  it('does not promote a finding for a stale head', () => {
    const staleHead = 'b'.repeat(40);
    const timepointInput = makeTimepointInput(fixtures[1]!);
    expect(() =>
      normalizeRestoreDrillTimepoints({
        ...timepointInput,
        drills: [{ ...timepointInput.drills[0]!, headSha: staleHead }],
      }),
    ).toThrow();

    expect(() =>
      normalizeRestoreObjectiveEvidence({
        ...makeObjectiveInput(fixtures[1]!),
        finding: { ...finding, headSha: staleHead },
      }),
    ).toThrow();
  });
});
