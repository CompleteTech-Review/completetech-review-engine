import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CARGO_FEATURE_EDGES_VERSION,
  compareCargoFeatureEdges,
  type CargoFeatureEdgeComparisonInput,
  type CargoFeatureEdgeComparisonResult,
  type CargoFeatureEdgeRecord,
} from '../src/cargo-feature-edges.js';

type ExpectedResult = Omit<CargoFeatureEdgeComparisonResult, 'adapterVersion'>;

type CorpusCase = {
  id: string;
  category: 'determinate' | 'unknown';
  notes: string;
  input: CargoFeatureEdgeComparisonInput;
  expected: ExpectedResult;
};

type CorpusDocument = {
  version: number;
  description: string;
  cases: CorpusCase[];
};

type ScoreSummary = {
  truePositives: number;
  falsePositives: number;
  misses: number;
  precision: number | null;
  recall: number | null;
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/cargo-selection-corpus-v1/corpus.json', import.meta.url),
);

const isChangeEdge = (edge: CargoFeatureEdgeRecord): boolean => edge.status !== 'present_in_both';

const changeEdgeKey = (caseId: string, edge: CargoFeatureEdgeRecord): string =>
  JSON.stringify([caseId, edge.status, edge.from, edge.to, edge.kind, edge.target, edge.optional]);

function scoreChangeEdges(expected: readonly string[], actual: readonly string[]): ScoreSummary {
  const unmatched = [...expected];
  let truePositives = 0;

  for (const observed of actual) {
    const index = unmatched.indexOf(observed);
    if (index < 0) continue;
    unmatched.splice(index, 1);
    truePositives += 1;
  }

  const falsePositives = actual.length - truePositives;
  const misses = unmatched.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;

  return {
    truePositives,
    falsePositives,
    misses,
    precision: precisionDenominator > 0 ? truePositives / precisionDenominator : null,
    recall: recallDenominator > 0 ? truePositives / recallDenominator : null,
  };
}

function assertPerfectChangeScore(expected: readonly string[], actual: readonly string[]): void {
  const metrics = scoreChangeEdges(expected, actual);
  if (metrics.misses > 0 || metrics.falsePositives > 0) {
    throw new Error(
      `cargo selection corpus mismatch: misses=${metrics.misses} falsePositives=${metrics.falsePositives}`,
    );
  }
}

const loadCorpus = (): CorpusDocument =>
  JSON.parse(readFileSync(corpusPath, 'utf8')) as CorpusDocument;

describe('cargo selection corpus v1', () => {
  it('replays synthetic fixtures with exact attribution, determinate scoring, and separate unknowns', () => {
    const corpus = loadCorpus();
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'dependency-kind-switch',
        'dual-version-retention',
        'import-rename-reordered-features',
        'missing-dep-kinds',
        'optional-edge-fixed-target',
        'target-selection-mismatch',
      ].sort(),
    );

    const expectedChanges: string[] = [];
    const actualChanges: string[] = [];
    const unknownCaseIds: string[] = [];

    for (const item of corpus.cases) {
      const snapshot = structuredClone(item.input);
      const result = compareCargoFeatureEdges(item.input);

      expect(item.input, `${item.id}: input must not be mutated`).toEqual(snapshot);
      expect(result, item.id).toEqual({
        adapterVersion: CARGO_FEATURE_EDGES_VERSION,
        ...item.expected,
      });

      if (item.category === 'unknown') {
        expect(result.status, item.id).toBe('inconclusive');
        expect(result.evidenceLevel, item.id).toBeNull();
        expect(result.edges, item.id).toEqual([]);
        unknownCaseIds.push(item.id);
        continue;
      }

      expect(result.status, item.id).toBe('compared');
      expect(result.complete, item.id).toBe(true);
      expect(result.evidenceLevel, item.id).toBe('static_tool');
      expect(result.evidenceCeiling, item.id).toBe('static_tool');

      expectedChanges.push(
        ...item.expected.edges.filter(isChangeEdge).map((edge) => changeEdgeKey(item.id, edge)),
      );
      actualChanges.push(
        ...result.edges.filter(isChangeEdge).map((edge) => changeEdgeKey(item.id, edge)),
      );
    }

    const metrics = scoreChangeEdges(expectedChanges, actualChanges);
    console.info('Cargo selection corpus v1 scores', {
      ...metrics,
      unknownCases: unknownCaseIds.length,
      unknownCaseIds,
    });

    assertPerfectChangeScore(expectedChanges, actualChanges);
    expect(metrics).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unknownCaseIds).toEqual(['target-selection-mismatch', 'missing-dep-kinds']);
  });

  it('fails scoring checks on a missed positive or a spurious result', () => {
    const corpus = loadCorpus();
    const expectedChanges = corpus.cases
      .filter((item) => item.category === 'determinate')
      .flatMap((item) =>
        item.expected.edges.filter(isChangeEdge).map((edge) => changeEdgeKey(item.id, edge)),
      );

    expect(expectedChanges.length).toBe(3);

    const missedPositive = expectedChanges.slice(1);
    expect(scoreChangeEdges(expectedChanges, missedPositive)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 1,
      precision: 1,
      recall: 2 / 3,
    });
    expect(() => assertPerfectChangeScore(expectedChanges, missedPositive)).toThrow(
      'misses=1 falsePositives=0',
    );

    const spuriousResult = [
      ...expectedChanges,
      changeEdgeKey('dual-version-retention', {
        status: 'added',
        from: 'app',
        to: 'codec@2.0.0',
        kind: 'normal',
        target: null,
        optional: false,
      }),
    ];
    expect(scoreChangeEdges(expectedChanges, spuriousResult)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 0,
      precision: 0.75,
      recall: 1,
    });
    expect(() => assertPerfectChangeScore(expectedChanges, spuriousResult)).toThrow(
      'misses=0 falsePositives=1',
    );
  });
});
