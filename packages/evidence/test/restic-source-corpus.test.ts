import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  RESTIC_SOURCE_REGRESSIONS_VERSION,
  reviewResticSourceRegressions,
  type ResticSourceRegression,
  type ResticSourceRegressionInput,
  type ResticSourceRegressionKind,
} from '../src/restic-source-regressions.js';

type ObservationLabel = {
  hostId: string;
  path: string;
  kind: ResticSourceRegressionKind;
  baseCoveringJobs: string[];
  headCoveringJobs: string[];
  headExcludedJobs: string[];
  headDisabledJobs: string[];
  headUnknownJobs: string[];
  headConflictingJobs: string[];
  uncertaintyReasons: string[];
};

type CorpusCase = {
  id: string;
  description: string;
  input: ResticSourceRegressionInput;
  expected: ObservationLabel[];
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
  new URL('../../../fixtures/evaluation/restic-source-corpus-v1/corpus.json', import.meta.url),
);

const REQUIRED_CASE_IDS = [
  'new-exclusion',
  'last-covering-job-disabled',
  'alternate-job-preserves-coverage',
  'restored-source',
  'similar-prefix-other-host',
  'incomplete-head-inventory',
] as const;

function canonicalKey(label: ObservationLabel): string {
  return JSON.stringify([
    label.hostId,
    label.path,
    label.kind,
    [...label.baseCoveringJobs].sort(),
    [...label.headCoveringJobs].sort(),
    [...label.headExcludedJobs].sort(),
    [...label.headDisabledJobs].sort(),
    [...label.headUnknownJobs].sort(),
    [...label.headConflictingJobs].sort(),
    [...label.uncertaintyReasons].sort(),
  ]);
}

function extractObservations(reportRows: readonly ResticSourceRegression[]): ObservationLabel[] {
  return reportRows.map((row) => ({
    hostId: row.hostId,
    path: row.path,
    kind: row.kind,
    baseCoveringJobs: row.baseCoveringJobs.map(({ id }) => id),
    headCoveringJobs: row.headCoveringJobs.map(({ id }) => id),
    headExcludedJobs: row.headExcludedJobs.map(({ id }) => id),
    headDisabledJobs: row.headDisabledJobs.map(({ id }) => id),
    headUnknownJobs: row.headUnknownJobs.map(({ id }) => id),
    headConflictingJobs: row.headConflictingJobs.map(({ id }) => id),
    uncertaintyReasons: [...row.uncertaintyReasons],
  }));
}

function scoreOneToOne(expected: readonly ObservationLabel[], actual: readonly ObservationLabel[]) {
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
    precision: precisionDenominator > 0 ? truePositives / precisionDenominator : null,
    recall: recallDenominator > 0 ? truePositives / recallDenominator : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('restic-source-corpus-v1');
  expect(corpus.agentId).toBe('recovery-guard');
  expect(corpus.checkerVersion).toBe(RESTIC_SOURCE_REGRESSIONS_VERSION);
  expect(corpus.scope).toMatch(/no filesystem traversal, backup commands, or recovery claims/i);
  const ids = corpus.cases.map(({ id }) => id);
  expect([...ids].sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  expect(new Set(ids).size).toBe(ids.length);
  for (const entry of corpus.cases) {
    for (const label of entry.expected) expect(label.hostId).toBeTruthy();
  }
  return corpus;
}

describe('RecoveryGuard restic source regression corpus v1', () => {
  it('matches every fixed case exactly and reports proven-loss metrics separately from unavailable cases', () => {
    const corpus = loadCorpus();
    const expectedAll: ObservationLabel[] = [];
    const actualAll: ObservationLabel[] = [];

    for (const entry of corpus.cases) {
      const report = reviewResticSourceRegressions(entry.input);
      expect(report.checkerVersion).toBe(RESTIC_SOURCE_REGRESSIONS_VERSION);
      expect(report.agentId).toBe('recovery-guard');
      expect(report.evidenceLevel).toBe('model_inferred');
      expect(report.limitations.join(' ')).toMatch(/cannot demonstrate backup execution/i);
      const actual = extractObservations(report.regressions);
      const score = scoreOneToOne(entry.expected, actual);
      expect(score.falsePositives, `${entry.id}: unexpected observations`).toBe(0);
      expect(score.falseNegatives, `${entry.id}: missing observations`).toBe(0);
      expectedAll.push(...entry.expected);
      actualAll.push(...actual);
    }

    const provenExpected = expectedAll.filter((label) => label.kind !== 'uncertain');
    const provenActual = actualAll.filter((label) => label.kind !== 'uncertain');
    const proven = scoreOneToOne(provenExpected, provenActual);
    const unavailable = expectedAll.filter((label) => label.kind === 'uncertain');
    const uncertainActual = actualAll.filter((label) => label.kind === 'uncertain');

    console.info('restic-source-corpus-v1 proven-loss precision/recall', proven);
    console.info('restic-source-corpus-v1 unavailable cases', {
      expected: unavailable.length,
      observed: uncertainActual.length,
      caseIds: corpus.cases
        .filter((entry) => entry.expected.some((label) => label.kind === 'uncertain'))
        .map(({ id }) => id),
    });
    expect(proven).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 3,
      recallDenominator: 3,
      precision: 1,
      recall: 1,
    });
    expect(unavailable).toHaveLength(1);
    expect(uncertainActual).toHaveLength(1);
    expect(unavailable[0]?.uncertaintyReasons).toEqual(['incomplete-inventory']);
  });

  it('rejects a wrong host, exact path, regression kind, or supporting job identity', () => {
    const entry = loadCorpus().cases.find(({ id }) => id === 'new-exclusion')!;
    const actual = extractObservations(reviewResticSourceRegressions(entry.input).regressions);
    expect(actual).toHaveLength(1);
    const expected = entry.expected[0]!;
    for (const changed of [
      { ...expected, hostId: 'host-b' },
      { ...expected, path: '/srv/payments-archive' },
      { ...expected, kind: 'absent' as const },
      { ...expected, headExcludedJobs: ['host-a/other'] },
    ]) {
      expect(scoreOneToOne([changed], actual)).toMatchObject({
        truePositives: 0,
        falsePositives: 1,
        falseNegatives: 1,
        precision: 0,
        recall: 0,
      });
    }
    expect(scoreOneToOne(entry.expected, [...actual, ...actual])).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 0,
    });
  });
});
