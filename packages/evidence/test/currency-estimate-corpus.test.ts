import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  type TokenCostProvenance,
  type TokenProjection,
  type TokenRate,
} from '../src/token-cost-estimate.js';
import {
  estimateTokenTotals,
  type CurrencyTokenEstimateTotal,
  type TokenEstimateDiagnostic,
} from '../src/token-estimate-totals.js';

interface CorpusCase {
  readonly id: string;
  readonly kind: 'seeded' | 'corrected' | 'clean';
  readonly summary: string;
  readonly provenance: TokenCostProvenance;
  readonly rates: readonly TokenRate[];
  readonly projections: readonly TokenProjection[];
}

interface CorpusFile {
  readonly version: number;
  readonly cases: readonly CorpusCase[];
}

interface ExpectedCase {
  readonly id: string;
  readonly scored: boolean;
  readonly coverage: 'complete' | 'partial';
  readonly partial: boolean;
  readonly estimateCount: number;
  readonly missingPriceCount: number;
  readonly missingPrices: readonly TokenEstimateDiagnostic[];
  readonly totals: readonly CurrencyTokenEstimateTotal[];
}

interface ExpectedFile {
  readonly version: number;
  readonly cases: readonly ExpectedCase[];
}

interface ScoreEntry {
  readonly id: string;
  readonly scored: boolean;
  readonly expected: readonly TokenEstimateDiagnostic[];
  readonly actual: readonly TokenEstimateDiagnostic[];
}

interface MissingPriceScore {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly misses: number;
  readonly precision: number | null;
  readonly recall: number | null;
  readonly unscoredCases: number;
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/currency-estimate-corpus-v1/corpus.json', import.meta.url),
);
const expectedPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/currency-estimate-corpus-v1/expected.json',
    import.meta.url,
  ),
);

const labelKey = (label: TokenEstimateDiagnostic): string =>
  JSON.stringify([label.code, label.model, label.revision]);

function collectUniqueIds(items: readonly { readonly id: string }[], source: string): Set<string> {
  const seen = new Set<string>();
  for (const item of items) {
    if (typeof item.id !== 'string' || item.id.trim().length === 0) {
      throw new Error(`missing case ID in ${source}`);
    }
    if (seen.has(item.id)) {
      throw new Error(`repeated case ID "${item.id}" in ${source}`);
    }
    seen.add(item.id);
  }
  return seen;
}

function assertMatchingCaseIds(
  corpusCases: readonly { readonly id: string }[],
  expectedCases: readonly { readonly id: string }[],
): void {
  const corpusIds = collectUniqueIds(corpusCases, 'corpus');
  const expectedIds = collectUniqueIds(expectedCases, 'expected');

  for (const id of corpusIds) {
    if (!expectedIds.has(id)) {
      throw new Error(`missing expected label for case ID "${id}"`);
    }
  }
  for (const id of expectedIds) {
    if (!corpusIds.has(id)) {
      throw new Error(`missing corpus fixture for case ID "${id}"`);
    }
  }
}

function scoreMissingPrices(entries: readonly ScoreEntry[]): MissingPriceScore {
  let truePositives = 0;
  let falsePositives = 0;
  let misses = 0;
  let unscoredCases = 0;

  for (const entry of entries) {
    if (!entry.scored) {
      unscoredCases += 1;
      continue;
    }
    const remaining = entry.expected.map(labelKey);
    for (const diagnostic of entry.actual) {
      const key = labelKey(diagnostic);
      const index = remaining.indexOf(key);
      if (index === -1) {
        falsePositives += 1;
      } else {
        remaining.splice(index, 1);
        truePositives += 1;
      }
    }
    misses += remaining.length;
  }

  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: precisionDenominator === 0 ? null : truePositives / precisionDenominator,
    recall: recallDenominator === 0 ? null : truePositives / recallDenominator,
    unscoredCases,
  };
}

function loadFixtures(): {
  readonly corpus: CorpusFile;
  readonly expected: ExpectedFile;
  readonly expectedById: Map<string, ExpectedCase>;
} {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as CorpusFile;
  const expected = JSON.parse(readFileSync(expectedPath, 'utf8')) as ExpectedFile;

  expect(corpus.version).toBe(1);
  expect(expected.version).toBe(1);
  assertMatchingCaseIds(corpus.cases, expected.cases);

  return {
    corpus,
    expected,
    expectedById: new Map(expected.cases.map((item) => [item.id, item])),
  };
}

describe('CostWise currency estimate corpus v1', () => {
  it('runs estimateTokenTotals on every fixture, checks totals and coverage separately, and scores missing-price labels', () => {
    const { corpus, expectedById } = loadFixtures();
    const scoreEntries: ScoreEntry[] = [];

    for (const item of corpus.cases) {
      const label = expectedById.get(item.id)!;
      const result = estimateTokenTotals(
        { rates: item.rates, projections: item.projections },
        item.provenance,
      );

      expect(result.provenance, `${item.id}: provenance`).toEqual(item.provenance);
      expect(result.report.kind, `${item.id}: report kind`).toBe('token-estimate-totals');
      expect(result.report.evidenceLevel, `${item.id}: evidence level`).toBe('static_tool');

      // Check partial coverage and counts separately from missing-price label scoring.
      expect(result.report.coverage, `${item.id}: coverage`).toBe(label.coverage);
      expect(result.report.partial, `${item.id}: partial flag`).toBe(label.partial);
      expect(result.report.estimateCount, `${item.id}: estimate count`).toBe(label.estimateCount);
      expect(result.report.missingPriceCount, `${item.id}: missing price count`).toBe(
        label.missingPriceCount,
      );

      // Assert exact per-currency totals without rounding or cross-currency mixing.
      expect(result.report.totals, `${item.id}: exact per-currency totals`).toEqual(label.totals);
      expect(JSON.parse(JSON.stringify(result)), `${item.id}: JSON-serializable`).toEqual(result);

      scoreEntries.push({
        id: item.id,
        scored: label.scored,
        expected: label.missingPrices,
        actual: result.report.diagnostics,
      });
    }

    const metrics = scoreMissingPrices(scoreEntries);
    console.info('CostWise currency estimate corpus missing-price scores', metrics);
    expect(metrics).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
      unscoredCases: 0,
    });
  });

  it('rejects missing or repeated case IDs between corpus and expected labels', () => {
    expect(() => assertMatchingCaseIds([{ id: '' }], [{ id: '' }])).toThrow('missing case ID');
    expect(() => assertMatchingCaseIds([{ id: 'dup' }, { id: 'dup' }], [{ id: 'dup' }])).toThrow(
      'repeated case ID "dup" in corpus',
    );
    expect(() => assertMatchingCaseIds([{ id: 'dup' }], [{ id: 'dup' }, { id: 'dup' }])).toThrow(
      'repeated case ID "dup" in expected',
    );
    expect(() => assertMatchingCaseIds([{ id: 'a' }, { id: 'b' }], [{ id: 'a' }])).toThrow(
      'missing expected label for case ID "b"',
    );
    expect(() => assertMatchingCaseIds([{ id: 'a' }], [{ id: 'a' }, { id: 'b' }])).toThrow(
      'missing corpus fixture for case ID "b"',
    );
  });

  it('scores each exact match once and detects wrong model or revision labels', () => {
    const { corpus, expectedById } = loadFixtures();
    const seeded = corpus.cases.find(({ id }) => id === 'seeded-missing-revision-nearby-priced')!;
    const seededLabel = expectedById.get(seeded.id)!;
    const actual = estimateTokenTotals(
      { rates: seeded.rates, projections: seeded.projections },
      seeded.provenance,
    ).report.diagnostics;

    // Duplicate actual diagnostic must count once as TP and once as FP.
    expect(
      scoreMissingPrices([
        {
          id: seeded.id,
          scored: true,
          expected: seededLabel.missingPrices,
          actual: [...actual, ...actual],
        },
      ]),
    ).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
      unscoredCases: 0,
    });

    // Wrong revision (the nearby priced revision) must be detected.
    expect(
      scoreMissingPrices([
        {
          id: seeded.id,
          scored: true,
          expected: [{ code: 'missing-price', model: 'model-alpha', revision: 'rev-2026-03' }],
          actual,
        },
      ]),
    ).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
      unscoredCases: 0,
    });

    // Wrong model for the same revision must be detected.
    expect(
      scoreMissingPrices([
        {
          id: seeded.id,
          scored: true,
          expected: [
            { code: 'missing-price', model: 'wrong-model', revision: 'rev-2026-04-unpriced' },
          ],
          actual,
        },
      ]),
    ).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
      unscoredCases: 0,
    });

    // Unscored case is counted separately and excluded from precision/recall.
    expect(
      scoreMissingPrices([
        {
          id: seeded.id,
          scored: true,
          expected: seededLabel.missingPrices,
          actual,
        },
        {
          id: 'excluded-case',
          scored: false,
          expected: [{ code: 'missing-price', model: 'm', revision: 'r' }],
          actual: [],
        },
      ]),
    ).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
      unscoredCases: 1,
    });
  });
});
