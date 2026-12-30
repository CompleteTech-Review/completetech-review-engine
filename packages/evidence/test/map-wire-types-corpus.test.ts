import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  diffProtobufMapTypes,
  type ProtobufMapTypeDiagnostic,
  type ProtobufMapTypesResult,
} from '../src/protobuf-map-types.js';

type CorpusCase = {
  id: string;
  category: 'determinate' | 'unknown';
  input: Parameters<typeof diffProtobufMapTypes>[0];
  expectedStatus: ProtobufMapTypesResult['status'];
  expected: ProtobufMapTypeDiagnostic[];
};
type InvalidCase = {
  id: string;
  input: unknown;
  expectedError: string;
};
type Corpus = {
  version: number;
  cases: CorpusCase[];
  invalidCases: InvalidCase[];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/map-wire-types-corpus-v1/corpus.json', import.meta.url),
);

const expectedCaseIds = [
  'changed-key-type',
  'changed-scalar-value-type',
  'same-short-message-distinct-packages',
  'simultaneous-key-and-value-change',
  'entry-rename-suppressed',
  'unrelated-field-numbers',
  'unchanged-map-clean',
  'incomplete-metadata-retains-deltas',
];
const expectedInvalidIds = [
  'invalid-key-float',
  'invalid-key-bytes',
  'invalid-key-double',
  'invalid-key-message',
];

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function score(expected: readonly unknown[], actual: readonly unknown[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(item));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function assertPerfectScore(metrics: ReturnType<typeof score>, context: string): void {
  if (metrics.falsePositives > 0 || metrics.misses > 0) {
    throw new Error(
      `${context}: expected exact match, got falsePositives=${metrics.falsePositives}, misses=${metrics.misses}`,
    );
  }
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedCaseIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  expect(corpus.invalidCases.map(({ id }) => id).sort()).toEqual([...expectedInvalidIds].sort());
  expect(new Set(corpus.invalidCases.map(({ id }) => id)).size).toBe(corpus.invalidCases.length);
  return corpus;
}

describe('protobuf map wire types corpus v1', () => {
  it('replays determinate cases with exact labels, scores precision/recall, and reports unknowns separately', () => {
    const corpus = loadCorpus();
    const determinateExpected: ProtobufMapTypeDiagnostic[] = [];
    const determinateActual: ProtobufMapTypeDiagnostic[] = [];
    const unknownCases: Array<{ id: string; status: string; diagnostics: number }> = [];

    for (const item of corpus.cases) {
      const result = diffProtobufMapTypes(item.input);
      expect(result.status, `${item.id}: status`).toBe(item.expectedStatus);
      for (const diagnostic of result.diagnostics) {
        expect(diagnostic.evidenceLevel, `${item.id}: evidenceLevel`).toBe('static_tool');
      }
      expect(result.diagnostics, `${item.id}: exact diagnostics and attribution`).toEqual(
        item.expected,
      );

      if (item.category === 'unknown') {
        unknownCases.push({
          id: item.id,
          status: result.status,
          diagnostics: result.diagnostics.length,
        });
        continue;
      }

      determinateExpected.push(...item.expected);
      determinateActual.push(...result.diagnostics);
    }

    const metrics = score(determinateExpected, determinateActual);
    assertPerfectScore(metrics, 'determinate corpus');
    console.info('Protobuf map wire types corpus scores', {
      ...metrics,
      unknownCases: unknownCases.length,
      unknownCaseIds: unknownCases.map(({ id }) => id),
    });

    expect(metrics).toEqual({
      truePositives: 5,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unknownCases).toEqual([
      { id: 'incomplete-metadata-retains-deltas', status: 'inconclusive', diagnostics: 3 },
    ]);
  });

  it('rejects invalid map key types separately from determinate comparisons', () => {
    const corpus = loadCorpus();
    for (const item of corpus.invalidCases) {
      expect(
        () => diffProtobufMapTypes(item.input as Parameters<typeof diffProtobufMapTypes>[0]),
        item.id,
      ).toThrow(item.expectedError);
    }
  });

  it('fails when a positive is missed, a spurious result is added, or a label is altered', () => {
    const corpus = loadCorpus();
    const expected = corpus.cases
      .filter((item) => item.category === 'determinate')
      .flatMap((item) => item.expected);
    const actual = [...expected];

    const missed = actual.slice(1);
    const missedMetrics = score(expected, missed);
    expect(missedMetrics).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 1,
      precision: 1,
      recall: 0.8,
    });
    expect(() => assertPerfectScore(missedMetrics, 'missed positive')).toThrow(/misses=1/);

    const spurious = [
      ...actual,
      {
        code: 'changed-map-key-type' as const,
        fullName: 'acme.spurious.v1.Extra',
        fieldNumber: 99,
        beforeType: 'string',
        afterType: 'int32',
        evidenceLevel: 'static_tool' as const,
      },
    ];
    const spuriousMetrics = score(expected, spurious);
    expect(spuriousMetrics).toEqual({
      truePositives: 5,
      falsePositives: 1,
      misses: 0,
      precision: 5 / 6,
      recall: 1,
    });
    expect(() => assertPerfectScore(spuriousMetrics, 'spurious result')).toThrow(
      /falsePositives=1/,
    );

    const altered = [...actual];
    altered[0] = { ...altered[0]!, fieldNumber: 999 } as ProtobufMapTypeDiagnostic;
    const alteredMetrics = score(expected, altered);
    expect(alteredMetrics).toEqual({
      truePositives: 4,
      falsePositives: 1,
      misses: 1,
      precision: 0.8,
      recall: 0.8,
    });
    expect(() => assertPerfectScore(alteredMetrics, 'altered label')).toThrow(
      /falsePositives=1, misses=1/,
    );
  });
});
