import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BACKUP_SCHEDULE_REVIEW_VERSION,
  reviewBackupSchedules,
  type BackupScheduleReviewInput,
  type BackupScheduleReviewReport,
  type CoverageUncertaintyReason,
  type ScheduleConflictReason,
  type ScheduleCoverageStatus,
} from '../src/backup-schedule-review.js';

type TargetObservationLabel = {
  caseId: string;
  kind: 'target-status';
  resourceId: string;
  diagnostic: ScheduleCoverageStatus;
  uncertaintyReasons: CoverageUncertaintyReason[];
};

type ConflictObservationLabel = {
  caseId: string;
  kind: 'schedule-conflict';
  resourceId: string;
  diagnostic: 'identity-conflict';
  reasons: ScheduleConflictReason[];
};

type UnknownMembershipObservationLabel = {
  caseId: string;
  kind: 'unknown-membership';
  resourceId: string;
  diagnostic: 'unknown-target-membership';
};

type BoundObservation =
  TargetObservationLabel | ConflictObservationLabel | UnknownMembershipObservationLabel;

type CorpusCase = {
  id: string;
  description: string;
  input: BackupScheduleReviewInput;
  expected: {
    targetObservations: TargetObservationLabel[];
    conflictObservations: ConflictObservationLabel[];
    unknownMembershipObservations: UnknownMembershipObservationLabel[];
  };
};

type Corpus = {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  checkerVersion: string;
  scope: string;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL('./fixtures/evaluation/recovery-guard-baseline-v1/corpus.json', import.meta.url),
);

const REQUIRED_CASE_IDS = [
  'defective-paused-schedule',
  'repaired-resumed-schedule',
  'healthy-control',
  'mixed-resources',
  'incomplete-inventory-and-unknown-membership',
  'namespace-identity-isolation',
] as const;

function canonicalKey(label: BoundObservation): string {
  switch (label.kind) {
    case 'target-status':
      return JSON.stringify([
        label.caseId,
        label.kind,
        label.resourceId,
        label.diagnostic,
        [...label.uncertaintyReasons].sort(),
      ]);
    case 'schedule-conflict':
      return JSON.stringify([
        label.caseId,
        label.kind,
        label.resourceId,
        label.diagnostic,
        [...label.reasons].sort(),
      ]);
    case 'unknown-membership':
      return JSON.stringify([label.caseId, label.kind, label.resourceId, label.diagnostic]);
  }
}

function extractObservations(
  caseId: string,
  report: BackupScheduleReviewReport,
): BoundObservation[] {
  const targetObservations: TargetObservationLabel[] = report.targets.map((target) => ({
    caseId,
    kind: 'target-status',
    resourceId: target.targetId,
    diagnostic: target.status,
    uncertaintyReasons: [...target.uncertaintyReasons].sort(),
  }));
  const conflictObservations: ConflictObservationLabel[] = report.conflicts.map((conflict) => ({
    caseId,
    kind: 'schedule-conflict',
    resourceId: conflict.id,
    diagnostic: 'identity-conflict',
    reasons: [...conflict.reasons].sort(),
  }));
  const unknownMembershipObservations: UnknownMembershipObservationLabel[] =
    report.unknownMembershipSchedules.map((schedule) => ({
      caseId,
      kind: 'unknown-membership',
      resourceId: schedule.id,
      diagnostic: 'unknown-target-membership',
    }));
  return [...targetObservations, ...conflictObservations, ...unknownMembershipObservations];
}

function flattenExpected(corpusCase: CorpusCase): BoundObservation[] {
  return [
    ...corpusCase.expected.targetObservations,
    ...corpusCase.expected.conflictObservations,
    ...corpusCase.expected.unknownMembershipObservations,
  ];
}

type Score = {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precisionDenominator: number;
  recallDenominator: number;
  precision: number | null;
  recall: number | null;
};

// Match observations one to one by canonical (case, resource, diagnostic) identity.
function scoreOneToOne(
  expected: readonly BoundObservation[],
  actual: readonly BoundObservation[],
): Score {
  const remaining = expected.map(canonicalKey);
  let truePositives = 0;
  for (const observation of actual) {
    const key = canonicalKey(observation);
    const index = remaining.indexOf(key);
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator > 0 ? truePositives / precisionDenominator : null,
    recall: recallDenominator > 0 ? truePositives / recallDenominator : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('recovery-guard-baseline-v1');
  expect(corpus.agentId).toBe('recovery-guard');
  expect(corpus.checkerVersion).toBe(BACKUP_SCHEDULE_REVIEW_VERSION);
  expect(corpus.scope).toMatch(/no restore or disaster recovery drill evidence/i);
  expect(corpus.cases.length).toBeGreaterThan(0);

  const ids = corpus.cases.map((entry) => entry.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...REQUIRED_CASE_IDS].sort());

  for (const entry of corpus.cases) {
    for (const label of flattenExpected(entry)) {
      expect(label.caseId, `label caseId must match ${entry.id}`).toBe(entry.id);
    }
  }
  return corpus;
}

const isFinding = (observation: BoundObservation): boolean =>
  !(observation.kind === 'target-status' && observation.diagnostic === 'active');

describe('RecoveryGuard baseline corpus v1', () => {
  it('replays every independently labeled case and reports one-to-one scores with explicit denominators', () => {
    const corpus = loadCorpus();
    const expectedAll: BoundObservation[] = [];
    const actualAll: BoundObservation[] = [];

    for (const entry of corpus.cases) {
      const report = reviewBackupSchedules(entry.input);
      expect(report.checkerVersion).toBe(BACKUP_SCHEDULE_REVIEW_VERSION);
      expect(report.agentId).toBe('recovery-guard');
      expect(report.evidenceLevel).toBe('model_inferred');
      expect(report.limitations.join(' ')).toMatch(/no cluster access, restore drills/i);

      const expected = flattenExpected(entry);
      const actual = extractObservations(entry.id, report);
      const caseScore = scoreOneToOne(expected, actual);

      expect(caseScore.falsePositives, `${entry.id}: unexpected observations`).toBe(0);
      expect(caseScore.falseNegatives, `${entry.id}: missing observations`).toBe(0);

      // Ensure unrelated schedule targets never produce spurious target assessments.
      const requiredIds = entry.input.requiredTargets.map((item) => item.targetId).sort();
      expect(report.targets.map((item) => item.targetId)).toEqual(requiredIds);

      expectedAll.push(...expected);
      actualAll.push(...actual);
    }

    const overall = scoreOneToOne(expectedAll, actualAll);
    const findings = scoreOneToOne(expectedAll.filter(isFinding), actualAll.filter(isFinding));
    const activeControls = scoreOneToOne(
      expectedAll.filter((obs) => !isFinding(obs)),
      actualAll.filter((obs) => !isFinding(obs)),
    );

    console.info('recovery-guard-baseline-v1 scores', { overall, findings, activeControls });

    expect(overall).toEqual({
      truePositives: 17,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 17,
      recallDenominator: 17,
      precision: 1,
      recall: 1,
    });
    expect(findings).toEqual({
      truePositives: 11,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 11,
      recallDenominator: 11,
      precision: 1,
      recall: 1,
    });
    expect(activeControls).toEqual({
      truePositives: 6,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 6,
      recallDenominator: 6,
      precision: 1,
      recall: 1,
    });
  });

  it('ignores unrelated schedules when no recovery targets are required', () => {
    const report = reviewBackupSchedules({
      inventoryComplete: true,
      requiredTargets: [],
      schedules: [
        {
          namespace: 'velero-ops',
          name: 'daily-unrelated',
          paused: false,
          targets: { kind: 'explicit', targetIds: ['unrelated-db'] },
        },
        {
          namespace: 'velero-dev',
          name: 'paused-unrelated',
          paused: true,
          targets: { kind: 'explicit', targetIds: ['scratch-db'] },
        },
      ],
    });

    expect(extractObservations('unrelated-only', report)).toEqual([]);
  });

  it('fails one-to-one scoring when a label is changed and prevents duplicate matches', () => {
    const corpus = loadCorpus();
    const defective = corpus.cases.find((entry) => entry.id === 'defective-paused-schedule');
    expect(defective).toBeDefined();

    const report = reviewBackupSchedules(defective!.input);
    const actual = extractObservations(defective!.id, report);
    const expected = flattenExpected(defective!);

    expect(actual).toHaveLength(1);

    const changedDiagnostic: BoundObservation[] = [
      { ...(expected[0] as TargetObservationLabel), diagnostic: 'active' },
    ];
    expect(scoreOneToOne(changedDiagnostic, actual)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 0,
      recall: 0,
    });

    const changedResource: BoundObservation[] = [
      { ...(expected[0] as TargetObservationLabel), resourceId: 'metrics-cache' },
    ];
    expect(scoreOneToOne(changedResource, actual)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 0,
      recall: 0,
    });

    // A duplicate actual observation cannot consume a single expected label twice.
    expect(scoreOneToOne(expected, [...actual, ...actual])).toEqual({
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
