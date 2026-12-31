import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEPENDENCY_REVIEW_DELTA_VERSION,
  normalizeDependencyReviewDelta,
  type DependencyReviewBinding,
  type DependencyReviewChange,
} from '../src/dependency-review-delta.js';
import {
  analyzeDependencyVersionCoexistence,
  DEPENDENCY_VERSION_COEXISTENCE_VERSION,
  type DependencyCoexistenceEntry,
  type DependencyCoordinate,
  type DependencyVersionCoexistenceReport,
} from '../src/dependency-version-coexistence.js';

type ExpectedNewSplit = {
  caseId: string;
  ecosystem: string;
  packageName: string;
  baseVersions: readonly string[];
  headVersions: readonly string[];
};

type CorpusCase = {
  id: string;
  description: string;
  binding: DependencyReviewBinding;
  base: {
    complete: boolean;
    dependencies: readonly DependencyCoordinate[];
  };
  delta: {
    complete: boolean;
    changes: readonly Omit<DependencyReviewChange, keyof DependencyReviewBinding>[];
  };
  expected: {
    status: 'complete' | 'inconclusive';
    baseComplete: boolean;
    deltaComplete: boolean;
    newSplits: readonly Omit<ExpectedNewSplit, 'caseId'>[];
    resolvedSplits: readonly DependencyCoexistenceEntry[];
    unchangedSplits: readonly DependencyCoexistenceEntry[];
  };
};

type Corpus = {
  schemaVersion: number;
  corpusId: string;
  deltaValidatorVersion: string;
  coexistenceAnalyzerVersion: string;
  provenance: string;
  scope: string;
  cases: readonly CorpusCase[];
};

type Score = {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precision: number | null;
  recall: number | null;
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/dependency-split-replay-v1/corpus.json', import.meta.url),
);

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('dependency-split-replay-v1');
  expect(corpus.deltaValidatorVersion).toBe(DEPENDENCY_REVIEW_DELTA_VERSION);
  expect(corpus.coexistenceAnalyzerVersion).toBe(DEPENDENCY_VERSION_COEXISTENCE_VERSION);
  expect(corpus.scope).toMatch(/synthetic/i);
  expect(corpus.scope).toMatch(/no registry/i);
  expect(new Set(corpus.cases.map((entry) => entry.id)).size).toBe(corpus.cases.length);
  return corpus;
}

function replayCase(entry: CorpusCase): DependencyVersionCoexistenceReport {
  const normalizedDelta = normalizeDependencyReviewDelta(entry.binding, {
    binding: entry.binding,
    complete: entry.delta.complete,
    changes: entry.delta.changes.map((change) => ({
      ...entry.binding,
      ...change,
    })),
  });

  return analyzeDependencyVersionCoexistence(
    entry.binding,
    {
      binding: entry.binding,
      complete: entry.base.complete,
      dependencies: entry.base.dependencies,
    },
    normalizedDelta,
  );
}

function newSplitKey(split: ExpectedNewSplit): string {
  return JSON.stringify([
    split.caseId,
    split.ecosystem,
    split.packageName,
    split.baseVersions,
    split.headVersions,
  ]);
}

function scoreNewSplits(
  expected: readonly ExpectedNewSplit[],
  actual: readonly ExpectedNewSplit[],
): Score {
  const remaining = expected.map(newSplitKey);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(newSplitKey(item));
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
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

describe('dependency split replay corpus v1', () => {
  it('replays the corpus from normalized Dependency Review changes and scores new splits', () => {
    const corpus = loadCorpus();
    const expectedNewSplits: ExpectedNewSplit[] = [];
    const actualNewSplits: ExpectedNewSplit[] = [];

    for (const entry of corpus.cases) {
      const report = replayCase(entry);

      expect(report.analyzerVersion).toBe(DEPENDENCY_VERSION_COEXISTENCE_VERSION);
      expect(report.evidenceLevel).toBe('static_tool');
      expect(report.status).toBe(entry.expected.status);
      expect(report.baseComplete).toBe(entry.expected.baseComplete);
      expect(report.deltaComplete).toBe(entry.expected.deltaComplete);

      if (entry.expected.status === 'inconclusive') {
        expect(report.summary.headCoordinateCount).toBeNull();
      } else {
        expect(report.summary.headCoordinateCount).not.toBeNull();
      }

      for (const split of entry.expected.newSplits) {
        expectedNewSplits.push({ caseId: entry.id, ...split });
      }
      for (const split of report.newSplits) {
        actualNewSplits.push({
          caseId: entry.id,
          ecosystem: split.ecosystem,
          packageName: split.packageName,
          baseVersions: split.baseVersions,
          headVersions: split.headVersions,
        });
      }
    }

    expect(expectedNewSplits).toHaveLength(1);
    expect(scoreNewSplits(expectedNewSplits, actualNewSplits)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('verifies status, manifest, and source evidence separately for resolved and retained groups', () => {
    const corpus = loadCorpus();

    for (const entry of corpus.cases) {
      const report = replayCase(entry);
      expect(report.resolvedSplits).toEqual(entry.expected.resolvedSplits);
      expect(report.unchangedSplits).toEqual(entry.expected.unchangedSplits);
    }

    const mixedCase = corpus.cases.find((entry) => entry.id === 'mixed-ecosystem-pr');
    expect(mixedCase).toBeDefined();
    const mixedReport = replayCase(mixedCase!);

    expect(mixedReport.resolvedSplits[0]).toMatchObject({
      ecosystem: 'pip',
      packageName: 'requests',
      status: 'resolved_split',
      headOccurrences: [
        {
          version: '2.32.0',
          manifest: 'services/auth/requirements.txt',
          source: 'syft',
        },
        {
          version: '2.32.0',
          manifest: 'services/billing/requirements.txt',
          source: 'dependency-review',
        },
      ],
    });

    expect(mixedReport.unchangedSplits[0]).toMatchObject({
      ecosystem: 'go',
      packageName: 'github.com/acme/cache',
      status: 'unchanged_split',
      baseOccurrences: [
        { version: 'v1.4.0', manifest: 'services/edge/go.mod', source: 'syft' },
        { version: 'v1.5.0', manifest: 'services/core/go.mod', source: 'trivy-fs' },
      ],
      headOccurrences: [
        { version: 'v1.4.0', manifest: 'services/worker/go.mod', source: 'dependency-review' },
        { version: 'v1.5.0', manifest: 'services/core/go.mod', source: 'trivy-fs' },
      ],
    });
  });

  it('keeps clean coordinated upgrade, shared exact version, and incomplete inventory free of new splits', () => {
    const corpus = loadCorpus();

    for (const id of [
      'coordinated-upgrade',
      'shared-exact-version',
      'incomplete-base-inventory',
      'incomplete-delta',
    ]) {
      const entry = corpus.cases.find((item) => item.id === id);
      expect(entry).toBeDefined();
      const report = replayCase(entry!);
      expect(report.newSplits).toEqual([]);
      expect(report.resolvedSplits).toEqual([]);
      expect(report.unchangedSplits).toEqual([]);
    }
  });

  it('drops both precision and recall when one expected coordinate changes without changing the count', () => {
    const corpus = loadCorpus();
    const expectedNewSplits: ExpectedNewSplit[] = corpus.cases.flatMap((entry) =>
      entry.expected.newSplits.map((split) => ({ caseId: entry.id, ...split })),
    );
    const actualNewSplits: ExpectedNewSplit[] = corpus.cases.flatMap((entry) =>
      replayCase(entry).newSplits.map((split) => ({
        caseId: entry.id,
        ecosystem: split.ecosystem,
        packageName: split.packageName,
        baseVersions: split.baseVersions,
        headVersions: split.headVersions,
      })),
    );

    const mutatedExpected: ExpectedNewSplit[] = expectedNewSplits.map((split, index) =>
      index === 0 ? { ...split, headVersions: ['1.2.0', '2.0.1'] } : split,
    );

    expect(mutatedExpected).toHaveLength(expectedNewSplits.length);
    const mutatedScore = scoreNewSplits(mutatedExpected, actualNewSplits);
    expect(mutatedScore).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
    expect(mutatedScore.precision).toBeLessThan(1);
    expect(mutatedScore.recall).toBeLessThan(1);
  });
});
