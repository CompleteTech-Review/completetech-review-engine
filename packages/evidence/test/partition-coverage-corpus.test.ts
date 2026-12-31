import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { MigrationSource } from '../src/migration-column-delta.js';
import {
  compareMigrationPartitionGaps,
  type MigrationPartitionGapDiagnostic,
  type MigrationPartitionGapInconclusive,
  type MigrationPartitionGapsInput,
} from '../src/migration-partition-gaps.js';

interface CorpusCase extends MigrationPartitionGapsInput {
  readonly id: string;
  readonly description: string;
}

interface ExpectedGap {
  readonly schema: string;
  readonly table: string;
  readonly partitionKey: string;
  readonly lostRange: {
    readonly lowerInclusive: string;
    readonly upperExclusive: string;
  };
}

interface CaseLabel {
  readonly id: string;
  readonly scorable: boolean;
  readonly expectedGaps: readonly ExpectedGap[];
  readonly expectedInconclusive: readonly MigrationPartitionGapInconclusive[];
  readonly expectedSources: readonly MigrationSource[];
}

interface ObservedCase {
  readonly id: string;
  readonly diagnostics: readonly MigrationPartitionGapDiagnostic[];
  readonly inconclusive: readonly MigrationPartitionGapInconclusive[];
}

interface ScoreSummary {
  readonly precision: number | null;
  readonly recall: number | null;
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly falseNegatives: number;
  readonly scoredCases: readonly string[];
  readonly unscoredCases: readonly string[];
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/partition-coverage-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { readonly version: number; readonly cases: readonly CorpusCase[] };

const labelsFile = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/partition-coverage-corpus-v1/labels.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { readonly version: number; readonly cases: readonly CaseLabel[] };

function indexUnique<T extends { readonly id: string }>(
  items: readonly T[],
  kind: string,
): Map<string, T> {
  const byId = new Map<string, T>();
  for (const item of items) {
    if (byId.has(item.id)) {
      throw new Error(`repeated ${kind} case id: ${item.id}`);
    }
    byId.set(item.id, item);
  }
  return byId;
}

function assertExactCaseIds(
  expected: ReadonlyMap<string, unknown>,
  actual: ReadonlyMap<string, unknown>,
  kind: string,
): void {
  for (const id of expected.keys()) {
    if (!actual.has(id)) {
      throw new Error(`missing ${kind} case id: ${id}`);
    }
  }
  for (const id of actual.keys()) {
    if (!expected.has(id)) {
      throw new Error(`unexpected ${kind} case id: ${id}`);
    }
  }
}

function gapKey(gap: ExpectedGap): string {
  return JSON.stringify([
    gap.schema,
    gap.table,
    gap.partitionKey,
    gap.lostRange.lowerInclusive,
    gap.lostRange.upperExclusive,
  ]);
}

function sourceKey(sources: readonly MigrationSource[]): string {
  return JSON.stringify(
    [...sources].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line)),
  );
}

function scorePartitionCorpus(
  cases: readonly CorpusCase[],
  labels: readonly CaseLabel[],
  observations: readonly ObservedCase[],
): ScoreSummary {
  const caseMap = indexUnique(cases, 'corpus');
  const labelMap = indexUnique(labels, 'label');
  const observationMap = indexUnique(observations, 'observation');

  assertExactCaseIds(caseMap, labelMap, 'label');
  assertExactCaseIds(caseMap, observationMap, 'observation');

  let truePositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  const scoredCases: string[] = [];
  const unscoredCases: string[] = [];

  for (const example of cases) {
    const label = labelMap.get(example.id)!;
    const observed = observationMap.get(example.id)!;

    if (!label.scorable) {
      unscoredCases.push(example.id);
      continue;
    }

    scoredCases.push(example.id);

    const remainingExpected = new Map<string, number>();
    for (const gap of label.expectedGaps) {
      const key = gapKey(gap);
      remainingExpected.set(key, (remainingExpected.get(key) ?? 0) + 1);
    }

    for (const diagnostic of observed.diagnostics) {
      const key = gapKey(diagnostic);
      const count = remainingExpected.get(key) ?? 0;
      if (count > 0) {
        truePositives += 1;
        if (count === 1) remainingExpected.delete(key);
        else remainingExpected.set(key, count - 1);
      } else {
        falsePositives += 1;
      }
    }

    for (const count of remainingExpected.values()) {
      falseNegatives += count;
    }
  }

  return {
    precision:
      truePositives + falsePositives === 0
        ? null
        : truePositives / (truePositives + falsePositives),
    recall:
      truePositives + falseNegatives === 0
        ? null
        : truePositives / (truePositives + falseNegatives),
    truePositives,
    falsePositives,
    falseNegatives,
    scoredCases,
    unscoredCases,
  };
}

const expectedCaseIds = [
  'split-interior-gap',
  'lost-boundary-value',
  'multiple-disjoint-losses',
  'preexisting-gap-excluded',
  'adjacent-replacement-clean',
  'rebalanced-split-clean',
  'corrected-revision-clean',
  'independent-clean-default-fallback',
  'independent-clean-multi-table-rename',
  'incomplete-before-inventory',
  'incomplete-after-inventory',
  'changed-partition-key-inconclusive',
  'dropped-default-partition-inconclusive',
];

const expectedUnscoredIds = [
  'incomplete-before-inventory',
  'incomplete-after-inventory',
  'changed-partition-key-inconclusive',
  'dropped-default-partition-inconclusive',
];

function replayAll(): ObservedCase[] {
  return corpus.cases.map((example) => {
    const result = compareMigrationPartitionGaps(example);
    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
    return {
      id: example.id,
      diagnostics: result.diagnostics,
      inconclusive: result.inconclusive,
    };
  });
}

describe('partition coverage corpus v1', () => {
  it('replays every versioned fixture, keeps labels separate, and scores exact matches once', () => {
    expect(corpus.version).toBe(1);
    expect(labelsFile.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual(expectedCaseIds);
    expect(labelsFile.cases.map(({ id }) => id)).toEqual(expectedCaseIds);

    for (const example of corpus.cases) {
      expect('labels' in example).toBe(false);
    }

    const observations = replayAll();
    const labelMap = indexUnique(labelsFile.cases, 'label');

    for (const observed of observations) {
      const label = labelMap.get(observed.id)!;
      expect(observed.inconclusive, `${observed.id}: inconclusive mismatch`).toEqual(
        label.expectedInconclusive,
      );
      if (!label.scorable) {
        expect(observed.diagnostics, `${observed.id}: unscored case must not emit gaps`).toEqual(
          [],
        );
      } else {
        for (const diagnostic of observed.diagnostics) {
          expect(sourceKey(diagnostic.sources), `${observed.id}: source attribution mismatch`).toBe(
            sourceKey(label.expectedSources),
          );
        }
      }
    }

    const summary = scorePartitionCorpus(corpus.cases, labelsFile.cases, observations);
    expect(summary).toEqual({
      precision: 1,
      recall: 1,
      truePositives: 7,
      falsePositives: 0,
      falseNegatives: 0,
      scoredCases: expectedCaseIds.filter((id) => !expectedUnscoredIds.includes(id)),
      unscoredCases: expectedUnscoredIds,
    });
  });

  it('excludes preexisting gaps from scored losses and checks unavailable inventories separately', () => {
    const preexisting = corpus.cases.find(({ id }) => id === 'preexisting-gap-excluded')!;
    const result = compareMigrationPartitionGaps(preexisting);
    expect(result.diagnostics.map((item) => item.lostRange)).toEqual([
      { lowerInclusive: '50', upperExclusive: '60' },
    ]);
    expect(
      result.diagnostics.some(
        (item) =>
          item.lostRange.lowerInclusive === '100' && item.lostRange.upperExclusive === '120',
      ),
    ).toBe(false);

    for (const id of expectedUnscoredIds) {
      const example = corpus.cases.find((item) => item.id === id)!;
      const unavailable = compareMigrationPartitionGaps(example);
      expect(unavailable.diagnostics).toEqual([]);
      expect(unavailable.inconclusive.length).toBe(1);
    }
  });

  it('detects wrong, missing, extra, and duplicate labels in the scorer', () => {
    const observations = replayAll();

    const wrongRangeLabels = labelsFile.cases.map((label) =>
      label.id === 'lost-boundary-value'
        ? {
            ...label,
            expectedGaps: [
              {
                schema: 'app',
                table: 'events',
                partitionKey: 'seq_id',
                lostRange: { lowerInclusive: '100', upperExclusive: '102' },
              },
            ],
          }
        : label,
    );
    const wrongRangeScore = scorePartitionCorpus(corpus.cases, wrongRangeLabels, observations);
    expect(wrongRangeScore.truePositives).toBe(6);
    expect(wrongRangeScore.falsePositives).toBe(1);
    expect(wrongRangeScore.falseNegatives).toBe(1);
    expect(wrongRangeScore.precision).toBeCloseTo(6 / 7);
    expect(wrongRangeScore.recall).toBeCloseTo(6 / 7);

    const missingLabel = labelsFile.cases.map((label) =>
      label.id === 'split-interior-gap' ? { ...label, expectedGaps: [] } : label,
    );
    const missingLabelScore = scorePartitionCorpus(corpus.cases, missingLabel, observations);
    expect(missingLabelScore.falsePositives).toBe(1);
    expect(missingLabelScore.falseNegatives).toBe(0);

    const spuriousLabel = labelsFile.cases.map((label) =>
      label.id === 'adjacent-replacement-clean'
        ? {
            ...label,
            expectedGaps: [
              {
                schema: 'app',
                table: 'sessions',
                partitionKey: 'shard_id',
                lostRange: { lowerInclusive: '50', upperExclusive: '51' },
              },
            ],
          }
        : label,
    );
    const spuriousLabelScore = scorePartitionCorpus(corpus.cases, spuriousLabel, observations);
    expect(spuriousLabelScore.falseNegatives).toBe(1);
    expect(spuriousLabelScore.falsePositives).toBe(0);

    const duplicateObservation = observations.map((observed) =>
      observed.id === 'lost-boundary-value'
        ? { ...observed, diagnostics: [...observed.diagnostics, ...observed.diagnostics] }
        : observed,
    );
    const duplicateScore = scorePartitionCorpus(
      corpus.cases,
      labelsFile.cases,
      duplicateObservation,
    );
    expect(duplicateScore.truePositives).toBe(7);
    expect(duplicateScore.falsePositives).toBe(1);
    expect(duplicateScore.falseNegatives).toBe(0);
  });

  it('rejects missing, unexpected, and repeated case IDs', () => {
    const observations = replayAll();

    expect(() =>
      scorePartitionCorpus(corpus.cases, labelsFile.cases.slice(1), observations),
    ).toThrow('missing label case id');

    expect(() =>
      scorePartitionCorpus(corpus.cases, labelsFile.cases, observations.slice(1)),
    ).toThrow('missing observation case id');

    expect(() =>
      scorePartitionCorpus(
        corpus.cases,
        [...labelsFile.cases, { ...labelsFile.cases[0]!, id: 'extra-case' }],
        observations,
      ),
    ).toThrow('unexpected label case id');

    expect(() =>
      scorePartitionCorpus([...corpus.cases, corpus.cases[0]!], labelsFile.cases, observations),
    ).toThrow('repeated corpus case id');

    expect(() =>
      scorePartitionCorpus(corpus.cases, [...labelsFile.cases, labelsFile.cases[0]!], observations),
    ).toThrow('repeated label case id');

    expect(() =>
      scorePartitionCorpus(corpus.cases, labelsFile.cases, [...observations, observations[0]!]),
    ).toThrow('repeated observation case id');
  });
});
