import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  normalizeRestoreObjectiveEvidence,
  type RestoreObjectiveEvidenceInput,
} from '../src/restore-objective-evidence.js';
import {
  normalizeRestoreDrillTimepoints,
  type RestoreDrillTimepointsInput,
} from '../src/restore-drill-timepoints.js';

type Case = {
  id: string;
  description: string;
  elapsedMs: number | null;
  dataLossMs: number | null;
  startedAt?: string;
  serviceRestoredAt?: string;
  latestRecoveredDataAt?: string;
  recoveryReferenceAt?: string;
  status: 'completed' | 'aborted';
  isolation: 'verified' | 'missing';
  expected: {
    rto: 'met' | 'exceeded' | 'unavailable';
    rpo: 'met' | 'exceeded' | 'unavailable';
    reproduced: boolean;
  };
};

type Corpus = {
  schemaVersion: number;
  corpusId: string;
  scope: string;
  objective: {
    rto: { value: number; unit: 'ms' };
    rpo: { value: number; unit: 'ms' };
  };
  cases: Case[];
  labels: { caseId: string; findingId: string; supported: boolean }[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/restore-objective-parity-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const scope = { installationId: 101, repositoryId: 202, headSha: 'a'.repeat(40) };
const finding = {
  fingerprint: 'dr-backup-rto-gap',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};
const target = 'synthetic-primary-database';
const drillId = 'synthetic-drill';

function timestampPair(start: string, milliseconds: number | null): string | null {
  if (milliseconds === null) return null;
  return new Date(Date.parse(start) + milliseconds).toISOString();
}

function replay(caseEntry: Case, corpus: Corpus) {
  const start = caseEntry.startedAt ?? '2026-04-01T10:00:00.000Z';
  const restored = caseEntry.serviceRestoredAt ?? timestampPair(start, caseEntry.elapsedMs);
  const dataStart = caseEntry.latestRecoveredDataAt ?? '2026-04-01T10:09:00.000Z';
  const dataEnd = caseEntry.recoveryReferenceAt ?? timestampPair(dataStart, caseEntry.dataLossMs);
  const timepointInput: RestoreDrillTimepointsInput = {
    scope,
    complete: true,
    recoveryTarget: target,
    finding,
    objective: corpus.objective,
    drills: [
      {
        ...scope,
        drillId,
        recoveryTarget: target,
        fingerprint: finding.fingerprint,
        tier: 1,
        status: caseEntry.status,
        source: 'test',
        startedAt: start,
        serviceRestoredAt: restored,
        latestRecoveredDataAt: dataStart,
        recoveryReferenceAt: dataEnd,
        isolationAttestation:
          caseEntry.isolation === 'verified'
            ? {
                verified: true,
                drillId,
                recoveryTarget: target,
                fingerprint: finding.fingerprint,
                headSha: scope.headSha,
              }
            : null,
      },
    ],
  };
  const measuredInput: RestoreObjectiveEvidenceInput = {
    scope,
    complete: true,
    recoveryTarget: target,
    finding,
    objective: corpus.objective,
    measurements: [
      {
        ...scope,
        recoveryTarget: target,
        fingerprint: finding.fingerprint,
        tier: 1,
        drillStatus: caseEntry.status,
        source: 'test',
        attestedSource: 'test',
        elapsedRestoreTime:
          caseEntry.elapsedMs === null ? null : { value: caseEntry.elapsedMs, unit: 'ms' },
        dataLossDuration:
          caseEntry.dataLossMs === null ? null : { value: caseEntry.dataLossMs, unit: 'ms' },
      },
    ],
  };
  return {
    timepoints: normalizeRestoreDrillTimepoints(timepointInput).evaluations[0]!,
    measured: normalizeRestoreObjectiveEvidence(measuredInput).evaluations[0]!,
  };
}

function score(labels: readonly { caseId: string; supported: boolean }[], predicted: Set<string>) {
  const positives = labels.filter((label) => label.supported);
  const truePositives = positives.filter((label) => predicted.has(label.caseId)).length;
  const falsePositives = [...predicted].filter(
    (caseId) => !labels.some((label) => label.caseId === caseId && label.supported),
  ).length;
  const falseNegatives = positives.length - truePositives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precisionDenominator: truePositives + falsePositives,
    recallDenominator: truePositives + falseNegatives,
    precision: truePositives / (truePositives + falsePositives) || 0,
    recall: truePositives / positives.length || 0,
  };
}

describe('restore objective parity corpus v1', () => {
  it('replays paired forms, compares shared semantics and scores supported findings', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.corpusId).toBe('restore-objective-parity-corpus-v1');
    expect(corpus.scope).toMatch(/synthetic.*no real recovery evidence/i);
    expect(new Set(corpus.cases.map((entry) => entry.id)).size).toBe(corpus.cases.length);
    expect(corpus.labels.map((label) => label.caseId).sort()).toEqual(
      corpus.cases.map((entry) => entry.id).sort(),
    );

    const timepointFindings = new Set<string>();
    const measuredFindings = new Set<string>();
    for (const entry of corpus.cases) {
      const label = corpus.labels.find((item) => item.caseId === entry.id);
      expect(label?.findingId).toBe(finding.fingerprint);
      const { timepoints, measured } = replay(entry, corpus);
      expect({ rto: timepoints.rto, rpo: timepoints.rpo }).toEqual({
        rto: entry.expected.rto,
        rpo: entry.expected.rpo,
      });
      expect({ rto: measured.rto, rpo: measured.rpo }).toEqual({
        rto: entry.expected.rto,
        rpo: entry.expected.rpo,
      });
      expect(measured.reproduced).toBe(
        entry.id === 'missing-isolation-evidence' ? true : entry.expected.reproduced,
      );
      expect(timepoints.reproduced).toBe(
        entry.id === 'missing-isolation-evidence' ? false : entry.expected.reproduced,
      );
      if (timepoints.reproduced) timepointFindings.add(entry.id);
      if (measured.reproduced) measuredFindings.add(entry.id);
      if (entry.id === 'unavailable-measurement') {
        expect(timepoints.elapsedRestoreTimeMs).toBeNull();
        expect(timepoints.dataLossDurationMs).toBeNull();
        expect(timepoints.rto).toBe('unavailable');
        expect(timepoints.rpo).toBe('unavailable');
        expect(measured.rto).toBe('unavailable');
        expect(measured.rpo).toBe('unavailable');
      }
    }

    const labels = corpus.labels.map(({ caseId, supported }) => ({ caseId, supported }));
    expect(score(labels, timepointFindings)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 1,
      recall: 1,
    });
    expect(score(labels, measuredFindings)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 0,
      precisionDenominator: 2,
      recallDenominator: 1,
      precision: 0.5,
      recall: 1,
    });
  });
});
