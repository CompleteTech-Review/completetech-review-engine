import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareTokenSpendToCeilings } from '../src/token-spend-ceilings.js';
import type { CurrencySpendCeiling } from '../src/token-spend-ceilings.js';
import type {
  TokenCostProvenance,
  TokenProjection,
  TokenRate,
} from '../src/token-cost-estimate.js';
import type { CurrencySpendCeilingComparison } from '../src/token-spend-ceilings.js';

type Case = {
  id: string;
  provenance: TokenCostProvenance;
  rates: TokenRate[];
  projections: TokenProjection[];
  ceilings: CurrencySpendCeiling[];
  expected: CurrencySpendCeilingComparison[];
  expectedReport: {
    coverage: 'complete' | 'partial';
    estimateCount: number;
    missingPriceCount: number;
    newOverageCount: number;
    existingOverageCount: number;
    uncertainCount: number;
  };
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/spend-threshold-crossings-v1/corpus.json', import.meta.url),
);

function score(expected: readonly string[], actual: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(item);
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('CostWise spend threshold crossings corpus v1', () => {
  it('replays exact per-PR currency labels and scores PR attribution', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: Case[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'pr-equality-stays-within-v1',
        'pr-fractional-crossing-v1',
        'pr-missing-rate-known-overage-v1',
        'pr-mixed-currency-distinct-limits-v1',
        'pr-reduction-still-over-v1',
      ].sort(),
    );

    const expected: string[] = [];
    const actual: string[] = [];
    for (const item of corpus.cases) {
      const { report } = compareTokenSpendToCeilings(
        { rates: item.rates, projections: item.projections, ceilings: item.ceilings },
        item.provenance,
      );
      expect(report.currencies, item.id).toEqual(item.expected);
      expect(
        {
          coverage: report.coverage,
          estimateCount: report.estimateCount,
          missingPriceCount: report.missingPriceCount,
          newOverageCount: report.newOverageCount,
          existingOverageCount: report.existingOverageCount,
          uncertainCount: report.uncertainCount,
        },
        item.id,
      ).toEqual(item.expectedReport);
      expected.push(...item.expected.map((label) => JSON.stringify([item.id, label])));
      actual.push(...report.currencies.map((label) => JSON.stringify([item.id, label])));
    }

    const result = score(expected, actual);
    console.info('CostWise spend threshold exact-label scores', result);
    expect(result).toEqual({
      truePositives: 6,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const movedLabel = [...expected];
    const original = movedLabel[0];
    expect(original).toBeDefined();
    const parsed = JSON.parse(original!) as [string, CurrencySpendCeilingComparison];
    movedLabel[0] = JSON.stringify(['pr-different-versioned-pr-v1', parsed[1]]);
    expect(score(movedLabel, actual)).toEqual({
      truePositives: 5,
      falsePositives: 1,
      misses: 1,
      precision: 5 / 6,
      recall: 5 / 6,
    });
  });
});
