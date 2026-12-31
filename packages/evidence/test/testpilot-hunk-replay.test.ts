import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildTestpilotHunkAttribution,
  type TestpilotHunkFile,
} from '../src/testpilot-hunk-attribution.js';
import type { TestCoverageReport } from '../src/testpilot-line-map.js';

interface Association {
  path: string;
  hunkId: string;
  testId: string;
}

interface ExpectedHunk {
  path: string;
  id: string;
  start: number;
  end: number;
  changedLines: number;
  coveredLines: number;
  testIds: readonly string[];
}

interface FileTotal {
  path: string;
  changedLines: number;
  coveredLines: number;
}

interface CorpusCase {
  id: string;
  head: string;
  changedFiles: TestpilotHunkFile[];
  reports: { testId: string; format: 'lcov' | 'cobertura-xml'; content: string }[];
  expected: {
    summary: { changedLines: number; coveredLines: number };
    fileTotals: FileTotal[];
    hunks: ExpectedHunk[];
    associations: Association[];
  };
}

interface Corpus {
  version: number;
  profile: string;
  provenance: string;
  repository: string;
  cases: CorpusCase[];
}

interface Score {
  truePositives: number;
  extras: number;
  misses: number;
  precision: number;
  recall: number;
}

const corpus = JSON.parse(
  readFileSync(
    new URL('../../../fixtures/evaluation/testpilot-hunk-replay-v1/corpus.json', import.meta.url),
    'utf8',
  ),
) as Corpus;
const provenance = { toolName: 'synthetic-coverage', toolVersion: '1', tier: 1 as const };

function associationKey(value: Association): string {
  return JSON.stringify([value.path, value.hunkId, value.testId]);
}

function scoreOneToOne(expected: readonly Association[], observed: readonly Association[]): Score {
  const expectedCounts = new Map<string, number>();
  for (const item of expected) {
    const key = associationKey(item);
    expectedCounts.set(key, (expectedCounts.get(key) ?? 0) + 1);
  }
  const observedCounts = new Map<string, number>();
  for (const item of observed) {
    const key = associationKey(item);
    observedCounts.set(key, (observedCounts.get(key) ?? 0) + 1);
  }

  let truePositives = 0;
  let extras = 0;
  let misses = 0;
  const allKeys = new Set([...expectedCounts.keys(), ...observedCounts.keys()]);
  for (const key of allKeys) {
    const e = expectedCounts.get(key) ?? 0;
    const o = observedCounts.get(key) ?? 0;
    truePositives += Math.min(e, o);
    if (o > e) extras += o - e;
    if (e > o) misses += e - o;
  }

  const precision = truePositives + extras === 0 ? 1 : truePositives / (truePositives + extras);
  const recall = truePositives + misses === 0 ? 1 : truePositives / (truePositives + misses);
  return { truePositives, extras, misses, precision, recall };
}

function replay(testCase: CorpusCase) {
  const binding = { repository: corpus.repository, head: testCase.head };
  const reports: TestCoverageReport[] = testCase.reports.map((report) => ({
    binding,
    testId: report.testId,
    attribution: 'per-test',
    format: report.format,
    provenance,
    bytes: Buffer.from(report.content),
  }));
  const result = buildTestpilotHunkAttribution(binding, testCase.changedFiles, reports);
  const hunks: ExpectedHunk[] = result.files.flatMap((file) =>
    file.hunks.map((hunk) => ({ path: file.path, ...hunk })),
  );
  const fileTotals: FileTotal[] = result.files.map((file) => ({
    path: file.path,
    changedLines: file.hunks.reduce((sum, hunk) => sum + hunk.changedLines, 0),
    coveredLines: file.hunks.reduce((sum, hunk) => sum + hunk.coveredLines, 0),
  }));
  const associations: Association[] = result.files.flatMap((file) =>
    file.hunks.flatMap((hunk) =>
      hunk.testIds.map((testId) => ({ path: file.path, hunkId: hunk.id, testId })),
    ),
  );
  return { result, hunks, fileTotals, associations };
}

describe('TestPilot hunk attribution replay corpus', () => {
  it('matches every hunk count, test identity, file total and association one to one', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.profile).toBe('testpilot-hunk-replay-v1');
    expect(corpus.provenance).toBe('independently-authored-synthetic');
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'adjacent-hunks-initial',
      'adjacent-hunks-corrected',
    ]);

    const [initial, corrected] = corpus.cases;
    expect(corrected!.changedFiles).toEqual(initial!.changedFiles);

    let truePositives = 0;
    let extras = 0;
    let misses = 0;

    for (const testCase of corpus.cases) {
      const { result, hunks, fileTotals, associations } = replay(testCase);
      expect(result.binding).toEqual({ repository: corpus.repository, head: testCase.head });
      expect(result.summary).toEqual(testCase.expected.summary);
      expect(fileTotals).toEqual(testCase.expected.fileTotals);
      expect(hunks).toEqual(testCase.expected.hunks);

      const score = scoreOneToOne(testCase.expected.associations, associations);
      expect(score).toEqual({
        truePositives: testCase.expected.associations.length,
        extras: 0,
        misses: 0,
        precision: 1,
        recall: 1,
      });

      truePositives += score.truePositives;
      extras += score.extras;
      misses += score.misses;
    }

    expect({
      truePositives,
      extras,
      misses,
      precision: truePositives / (truePositives + extras),
      recall: truePositives / (truePositives + misses),
    }).toEqual({ truePositives: 10, extras: 0, misses: 0, precision: 1, recall: 1 });
  });

  it('produces an extra and a miss when shifting an association across an adjacent boundary', () => {
    const initial = corpus.cases[0]!;
    const { associations } = replay(initial);
    const shifted = associations.map((entry) =>
      entry.path === 'src/checkout.ts' &&
      entry.hunkId === 'hunk-left' &&
      entry.testId === 'test-single-line'
        ? { ...entry, hunkId: 'hunk-right' }
        : entry,
    );

    const score = scoreOneToOne(initial.expected.associations, shifted);
    expect(score).toEqual({
      truePositives: 3,
      extras: 1,
      misses: 1,
      precision: 0.75,
      recall: 0.75,
    });
  });

  it('counts duplicate identical associations as extras under one-to-one scoring', () => {
    const initial = corpus.cases[0]!;
    const duplicated = [...initial.expected.associations, initial.expected.associations[0]!];
    const score = scoreOneToOne(initial.expected.associations, duplicated);
    expect(score).toEqual({
      truePositives: 4,
      extras: 1,
      misses: 0,
      precision: 0.8,
      recall: 1,
    });
  });
});
