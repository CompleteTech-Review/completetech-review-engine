import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareBackupRetention } from '../src/pgbackrest-retention-changes.js';
import type {
  BackupRetentionReviewInput,
  RetentionAssessmentStatus,
} from '../src/backup-retention-review.js';
import type { BackupRetentionChangesReport } from '../src/pgbackrest-retention-changes.js';

type TransitionKind = 'newly-unmet' | 'persistent-shortfall' | 'recovered' | 'newly-unknown';
type TransitionLabel = {
  caseId: string;
  kind: TransitionKind;
  stanza: string;
  repository: string;
  retentionKind: 'full-count' | 'time';
  objective: number;
  objectiveUnit: 'full-count' | 'hour';
  before: RetentionAssessmentStatus;
  after: RetentionAssessmentStatus;
};
type CorpusCase = {
  id: string;
  description: string;
  before: BackupRetentionReviewInput;
  after: BackupRetentionReviewInput;
  expected: TransitionLabel[];
  reject?: boolean;
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  checkerVersion: string;
  scope: string;
  cases: CorpusCase[];
};
type Score = {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precisionDenominator: number;
  recallDenominator: number;
  precision: number | null;
  recall: number | null;
};

const corpusPath = fileURLToPath(
  new URL('./fixtures/evaluation/pgbackrest-objective-corpus-v1/corpus.json', import.meta.url),
);
const REQUIRED_CASE_IDS = [
  'transition-matrix',
  'equivalent-units-and-full-count',
  'ambiguous-and-incomplete-unknowns',
  'repository-scope-migration',
  'mismatched-objectives-reject',
] as const;

function canonicalKey(label: TransitionLabel): string {
  return JSON.stringify([
    label.caseId,
    label.kind,
    label.stanza,
    label.repository,
    label.retentionKind,
    label.objective,
    label.objectiveUnit,
    label.before,
    label.after,
  ]);
}

function extractTransitions(
  caseId: string,
  report: BackupRetentionChangesReport,
): TransitionLabel[] {
  const collections: readonly [TransitionKind, BackupRetentionChangesReport['newlyUnmet']][] = [
    ['newly-unmet', report.newlyUnmet],
    ['persistent-shortfall', report.persistentShortfalls],
    ['recovered', report.recoveredCoverage],
    ['newly-unknown', report.newlyUnknown],
  ];
  return collections.flatMap(([kind, changes]) =>
    changes.map(({ before, after }) => {
      const objective = after.requiredQuantity ?? before.requiredQuantity;
      if (objective === undefined) throw new Error(`missing objective in ${caseId}`);
      return {
        caseId,
        kind,
        stanza: after.stanza,
        repository: after.repository,
        retentionKind: after.kind,
        objective,
        objectiveUnit: after.kind === 'time' ? 'hour' : 'full-count',
        before: before.status,
        after: after.status,
      };
    }),
  );
}

function scoreOneToOne(
  expected: readonly TransitionLabel[],
  actual: readonly TransitionLabel[],
): Score {
  const remaining = expected.map(canonicalKey);
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(canonicalKey(observation));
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
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('pgbackrest-objective-corpus-v1');
  expect(corpus.agentId).toBe('recovery-guard');
  expect(corpus.checkerVersion).toBe('1.0.0');
  expect(corpus.scope).toMatch(/configuration analysis only/i);
  expect([...corpus.cases.map(({ id }) => id)].sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  for (const entry of corpus.cases) {
    for (const label of entry.expected) expect(label.caseId).toBe(entry.id);
  }
  return corpus;
}

describe('pgBackRest objective corpus v1', () => {
  it('replays independently labeled transitions with exact objective and scope scoring', () => {
    const corpus = loadCorpus();
    const expected: TransitionLabel[] = [];
    const actual: TransitionLabel[] = [];
    const unknownExpected: TransitionLabel[] = [];
    const unknownActual: TransitionLabel[] = [];
    const cleanExpected: TransitionLabel[] = [];
    const cleanActual: TransitionLabel[] = [];

    for (const entry of corpus.cases) {
      if (entry.reject) {
        expect(() => compareBackupRetention({ before: entry.before, after: entry.after })).toThrow(
          /^invalid normalized input$/,
        );
        expect(entry.expected).toEqual([]);
        continue;
      }
      const report = compareBackupRetention({ before: entry.before, after: entry.after });
      expect(report.agentId).toBe('recovery-guard');
      expect(report.evidenceLevel).toBe('model_inferred');
      const observations = extractTransitions(entry.id, report);
      expect(scoreOneToOne(entry.expected, observations), entry.id).toMatchObject({
        falsePositives: 0,
        falseNegatives: 0,
      });
      expected.push(...entry.expected);
      actual.push(...observations);
      unknownExpected.push(...entry.expected.filter(({ kind }) => kind === 'newly-unknown'));
      unknownActual.push(...observations.filter(({ kind }) => kind === 'newly-unknown'));
      cleanExpected.push(...entry.expected.filter(({ kind }) => kind !== 'newly-unknown'));
      cleanActual.push(...observations.filter(({ kind }) => kind !== 'newly-unknown'));

      if (entry.id === 'equivalent-units-and-full-count') {
        expect(observations).toEqual([]);
      }
    }

    const overall = scoreOneToOne(expected, actual);
    const unknown = scoreOneToOne(unknownExpected, unknownActual);
    const known = scoreOneToOne(cleanExpected, cleanActual);
    console.info('pgbackrest-objective-corpus-v1 scores', { overall, unknown, known });
    expect(overall).toEqual({
      truePositives: 8,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 8,
      recallDenominator: 8,
      precision: 1,
      recall: 1,
    });
    expect(unknown).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 3,
      recallDenominator: 3,
      precision: 1,
      recall: 1,
    });
    expect(known).toEqual({
      truePositives: 5,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 5,
      recallDenominator: 5,
      precision: 1,
      recall: 1,
    });
  });

  it('scores a perturbed objective and repository as one extra and one missed label', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find(({ id }) => id === 'repository-scope-migration')!;
    const report = compareBackupRetention({ before: entry.before, after: entry.after });
    const observations = extractTransitions(entry.id, report);
    const changed = entry.expected.map((label, index) =>
      index === 0 ? { ...label, repository: 'repo9', objective: label.objective + 1 } : label,
    );
    expect(scoreOneToOne(changed, observations)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
