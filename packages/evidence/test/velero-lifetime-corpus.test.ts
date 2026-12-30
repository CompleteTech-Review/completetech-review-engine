import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  VELERO_RETENTION_OBJECTIVES_VERSION,
  reviewVeleroRetentionObjectives,
  type VeleroRetentionObjectivesInput,
  type VeleroRetentionUncertaintyReason,
} from '../src/velero-retention-objectives.js';

type Observation = {
  caseId: string;
  namespace: string;
  name: string;
  status: 'sufficient' | 'shortfall' | 'unknown';
  declaredSeconds?: string;
  requiredSeconds?: string;
  sources: { file: string; line: number }[];
  uncertaintyReasons: VeleroRetentionUncertaintyReason[];
};

type CorpusCase = {
  id: string;
  description: string;
  input: VeleroRetentionObjectivesInput;
  expected: Observation[];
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
  new URL('../../../fixtures/evaluation/velero-lifetime-corpus-v1/corpus.json', import.meta.url),
);
const REQUIRED_CASE_IDS = [
  'namespace-scoped-shortfall-and-peer',
  'equivalent-hour-and-day-declarations',
  'repaired-schedule',
  'conflicting-declarations',
  'independent-uncertainties',
] as const;

function canonicalKey(observation: Observation): string {
  return JSON.stringify([
    observation.caseId,
    observation.namespace,
    observation.name,
    observation.status,
    observation.declaredSeconds ?? null,
    observation.requiredSeconds ?? null,
    observation.sources.map(({ file, line }) => [file, line]),
    [...observation.uncertaintyReasons].sort(),
  ]);
}

function scoreOneToOne(expected: readonly Observation[], actual: readonly Observation[]): Score {
  const remaining = expected.map(canonicalKey);
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(canonicalKey(observation));
    if (index < 0) continue;
    truePositives += 1;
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
  expect(corpus.corpusId).toBe('velero-lifetime-corpus-v1');
  expect(corpus.agentId).toBe('recovery-guard');
  expect(corpus.checkerVersion).toBe(VELERO_RETENTION_OBJECTIVES_VERSION);
  expect(corpus.scope).toMatch(/does not show that backups ran or that data was restored/i);
  const ids = corpus.cases.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  for (const entry of corpus.cases) {
    for (const label of entry.expected) expect(label.caseId).toBe(entry.id);
  }
  return corpus;
}

function observe(caseId: string, input: VeleroRetentionObjectivesInput): Observation[] {
  return reviewVeleroRetentionObjectives(input).assessments.map((assessment) => ({
    caseId,
    namespace: assessment.namespace,
    name: assessment.name,
    status: assessment.status,
    ...(assessment.declaredSeconds === undefined
      ? {}
      : { declaredSeconds: assessment.declaredSeconds }),
    ...(assessment.requiredSeconds === undefined
      ? {}
      : { requiredSeconds: assessment.requiredSeconds }),
    sources: [...assessment.sources],
    uncertaintyReasons: [...assessment.uncertaintyReasons].sort(),
  }));
}

describe('RecoveryGuard Velero lifetime corpus v1', () => {
  it('replays independently authored labels and reports one-to-one precision and recall', () => {
    const corpus = loadCorpus();
    const expected: Observation[] = [];
    const actual: Observation[] = [];
    for (const entry of corpus.cases) {
      const report = reviewVeleroRetentionObjectives(entry.input);
      expect(report.agentId).toBe('recovery-guard');
      expect(report.evidenceLevel).toBe('model_inferred');
      expect(report.limitations.join(' ')).toMatch(/does not establish that a schedule ran/i);
      const observed = observe(entry.id, entry.input);
      expect(scoreOneToOne(entry.expected, observed)).toEqual({
        truePositives: entry.expected.length,
        falsePositives: 0,
        falseNegatives: 0,
        precisionDenominator: entry.expected.length,
        recallDenominator: entry.expected.length,
        precision: 1,
        recall: 1,
      });
      expected.push(...entry.expected);
      actual.push(...observed);
    }
    const overall = scoreOneToOne(expected, actual);
    console.info('velero-lifetime-corpus-v1 scores', overall);
    expect(overall).toEqual({
      truePositives: 8,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 8,
      recallDenominator: 8,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a changed label as one miss and one extra, with one-to-one matching', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find(({ id }) => id === 'namespace-scoped-shortfall-and-peer')!;
    const expected = entry.expected;
    const actual = observe(entry.id, entry.input);
    const changed = [...expected];
    changed[0] = { ...changed[0]!, declaredSeconds: '432001' };
    expect(scoreOneToOne(changed, actual)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 0.5,
      recall: 0.5,
    });
    expect(scoreOneToOne(expected, [...actual, ...actual])).toEqual({
      truePositives: 2,
      falsePositives: 2,
      falseNegatives: 0,
      precisionDenominator: 4,
      recallDenominator: 2,
      precision: 0.5,
      recall: 1,
    });
  });
});
