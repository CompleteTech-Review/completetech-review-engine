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
  type ScheduleRef,
} from '../src/backup-schedule-review.js';

type TargetLabel = {
  caseId: string;
  kind: 'target-status';
  resourceId: string;
  diagnostic: ScheduleCoverageStatus;
  uncertaintyReasons: CoverageUncertaintyReason[];
  witnesses: {
    activeSchedules: string[];
    pausedSchedules: string[];
    unknownSchedules: string[];
    conflictingSchedules: string[];
  };
};

type ConflictLabel = {
  caseId: string;
  kind: 'schedule-conflict';
  resourceId: string;
  diagnostic: 'identity-conflict';
  reasons: ScheduleConflictReason[];
};

type UnknownMembershipLabel = {
  caseId: string;
  kind: 'unknown-membership';
  resourceId: string;
  diagnostic: 'unknown-target-membership';
};

type Label = TargetLabel | ConflictLabel | UnknownMembershipLabel;
type CorpusCase = {
  id: string;
  description: string;
  input: BackupScheduleReviewInput;
  expected: {
    targetObservations: TargetLabel[];
    conflictObservations: ConflictLabel[];
    unknownMembershipObservations: UnknownMembershipLabel[];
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
  new URL('./fixtures/evaluation/velero-schedule-status-corpus-v1/corpus.json', import.meta.url),
);
const REQUIRED_CASE_IDS = [
  'two-active-schedules-one-target',
  'namespace-qualified-equal-names',
  'paused-with-active-alternative',
  'actionable-paused-and-absent-gaps',
  'unknown-membership',
  'conflicting-identity',
  'truncated-inventory',
] as const;

function canonicalKey(label: Label): string {
  if (label.kind === 'target-status') {
    return JSON.stringify([
      label.caseId,
      label.kind,
      label.resourceId,
      label.diagnostic,
      [...label.uncertaintyReasons].sort(),
      {
        activeSchedules: [...label.witnesses.activeSchedules].sort(),
        pausedSchedules: [...label.witnesses.pausedSchedules].sort(),
        unknownSchedules: [...label.witnesses.unknownSchedules].sort(),
        conflictingSchedules: [...label.witnesses.conflictingSchedules].sort(),
      },
    ]);
  }
  if (label.kind === 'schedule-conflict') {
    return JSON.stringify([
      label.caseId,
      label.kind,
      label.resourceId,
      label.diagnostic,
      [...label.reasons].sort(),
    ]);
  }
  return JSON.stringify([label.caseId, label.kind, label.resourceId, label.diagnostic]);
}

const scheduleIds = (refs: readonly ScheduleRef[]) => refs.map((ref) => ref.id).sort();

function extract(caseId: string, report: BackupScheduleReviewReport): Label[] {
  return [
    ...report.targets.map((target): TargetLabel => ({
      caseId,
      kind: 'target-status',
      resourceId: target.targetId,
      diagnostic: target.status,
      uncertaintyReasons: [...target.uncertaintyReasons].sort(),
      witnesses: {
        activeSchedules: scheduleIds(target.activeSchedules),
        pausedSchedules: scheduleIds(target.pausedSchedules),
        unknownSchedules: scheduleIds(target.unknownSchedules),
        conflictingSchedules: scheduleIds(target.conflictingSchedules),
      },
    })),
    ...report.conflicts.map((conflict): ConflictLabel => ({
      caseId,
      kind: 'schedule-conflict',
      resourceId: conflict.id,
      diagnostic: 'identity-conflict',
      reasons: [...conflict.reasons].sort(),
    })),
    ...report.unknownMembershipSchedules.map((schedule): UnknownMembershipLabel => ({
      caseId,
      kind: 'unknown-membership',
      resourceId: schedule.id,
      diagnostic: 'unknown-target-membership',
    })),
  ];
}

function expectedFor(entry: CorpusCase): Label[] {
  return [
    ...entry.expected.targetObservations,
    ...entry.expected.conflictObservations,
    ...entry.expected.unknownMembershipObservations,
  ];
}

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = expected.map(canonicalKey);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(canonicalKey(item));
    if (index >= 0) {
      truePositives++;
      remaining.splice(index, 1);
    }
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
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('velero-schedule-status-corpus-v1');
  expect(corpus.agentId).toBe('recovery-guard');
  expect(corpus.checkerVersion).toBe(BACKUP_SCHEDULE_REVIEW_VERSION);
  const ids = corpus.cases.map((entry) => entry.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  for (const entry of corpus.cases) {
    for (const label of expectedFor(entry)) {
      expect(label.caseId, `label caseId must match ${entry.id}`).toBe(entry.id);
    }
  }
  return corpus;
}

const isActionableGap = (label: Label) =>
  label.kind === 'target-status' &&
  (label.diagnostic === 'paused-only' || label.diagnostic === 'absent');
const isUnknown = (label: Label) =>
  label.kind === 'target-status' && label.diagnostic === 'unknown';

describe('Velero schedule status corpus v1', () => {
  it('matches independent target, witness, conflict, and unknown-membership labels one to one', () => {
    const corpus = loadCorpus();
    const expected: Label[] = [];
    const actual: Label[] = [];
    for (const entry of corpus.cases) {
      const report = reviewBackupSchedules(entry.input);
      expect(report.checkerVersion).toBe(BACKUP_SCHEDULE_REVIEW_VERSION);
      expect(report.evidenceLevel).toBe('model_inferred');
      expect(report.limitations.join(' ')).toMatch(/cannot demonstrate backup success/i);
      const expectedCase = expectedFor(entry);
      const actualCase = extract(entry.id, report);
      expect(score(expectedCase, actualCase), entry.id).toMatchObject({
        falsePositives: 0,
        falseNegatives: 0,
      });
      expect(report.targets.map((target) => target.targetId)).toEqual(
        entry.input.requiredTargets.map(({ targetId }) => targetId).sort(),
      );
      expected.push(...expectedCase);
      actual.push(...actualCase);
    }

    const actionable = score(expected.filter(isActionableGap), actual.filter(isActionableGap));
    const unknown = score(expected.filter(isUnknown), actual.filter(isUnknown));
    const all = score(expected, actual);
    console.info('velero-schedule-status-corpus-v1 scores', { all, actionable, unknown });
    expect(all).toEqual({
      truePositives: 11,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 11,
      recallDenominator: 11,
      precision: 1,
      recall: 1,
    });
    expect(actionable).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 1,
      recall: 1,
    });
    expect(unknown).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 4,
      recallDenominator: 4,
      precision: 1,
      recall: 1,
    });
  });

  it('keeps a target covered after one of two active schedules is removed', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find((item) => item.id === 'two-active-schedules-one-target')!;
    const reduced: BackupScheduleReviewInput = {
      ...entry.input,
      schedules: entry.input.schedules.slice(1),
    };
    const target = reviewBackupSchedules(reduced).targets[0]!;
    expect(target.status).toBe('active');
    expect(scheduleIds(target.activeSchedules)).toEqual(['velero-prod/nightly']);
  });

  it('rejects a deliberately wrong independent label and duplicate matches', () => {
    const entry = loadCorpus().cases.find(
      (item) => item.id === 'actionable-paused-and-absent-gaps',
    )!;
    const actual = extract(entry.id, reviewBackupSchedules(entry.input));
    const expected = expectedFor(entry);
    const wrong = [{ ...(expected[0] as TargetLabel), diagnostic: 'active' as const }];
    expect(score(wrong, actual.slice(0, 1))).toMatchObject({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
    expect(
      score(expected.slice(0, 1), [...actual.slice(0, 1), ...actual.slice(0, 1)]),
    ).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 0.5,
      recall: 1,
    });
  });
});
