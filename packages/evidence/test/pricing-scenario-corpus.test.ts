import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { estimateTokenScenarios } from '../src/token-estimate-scenarios.js';
import type {
  TokenCostProvenance,
  TokenProjection,
  TokenRate,
} from '../src/token-cost-estimate.js';

interface Scenario {
  revision: string;
  rates: TokenRate[];
  expectedTotals: unknown[];
}
interface Corpus {
  corpusId: string;
  workloadId: string;
  provenance: TokenCostProvenance;
  projections: TokenProjection[];
  scenarios: [Scenario, Scenario];
  expectedDiagnosticSets: Record<string, string[]>;
}
interface DiagnosticLabel {
  code: string;
  model: string;
  revisions: readonly [string, string];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/pricing-scenario-corpus-v1/corpus.json', import.meta.url),
);

function loadCorpus(): Corpus {
  return JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
}

function diagnosticKey(item: DiagnosticLabel): string {
  return `${item.code}|${item.model}|${item.revisions[0]}|${item.revisions[1]}`;
}

function score(actual: readonly string[], expected: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(item);
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: truePositives + extras ? truePositives / (truePositives + extras) : 1,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : 1,
  };
}

describe('CostWise pricing scenario corpus v1', () => {
  it('replays hand-labeled exact totals and partial coverage for both revisions', () => {
    const corpus = loadCorpus();
    expect(corpus.corpusId).toBe('pricing-scenario-corpus-v1');
    const result = estimateTokenScenarios(
      {
        workloadId: corpus.workloadId,
        projections: corpus.projections,
        scenarios: corpus.scenarios,
      },
      corpus.provenance,
    );

    expect(
      result.report.scenarios.map(({ revision, totals }) => ({ revision, totals: totals.totals })),
    ).toEqual(
      corpus.scenarios.map(({ revision, expectedTotals }) => ({
        revision,
        totals: expectedTotals,
      })),
    );
    expect(result.report.coverage).toBe('partial');
    expect(result.report.partial).toBe(true);
    expect(result.report.scenarios.map(({ totals }) => totals.coverage)).toEqual([
      'complete',
      'partial',
    ]);
    expect(result.report.scenarios.map(({ totals }) => totals.partial)).toEqual([false, true]);
    expect(result.report.scenarios.map(({ totals }) => totals.missingPriceCount)).toEqual([0, 1]);
  });

  it('scores named diagnostic sets one to one and detects a changed hand label', () => {
    const corpus = loadCorpus();
    const result = estimateTokenScenarios(
      {
        workloadId: corpus.workloadId,
        projections: corpus.projections,
        scenarios: corpus.scenarios,
      },
      corpus.provenance,
    );
    const actual = result.report.diagnostics.map(diagnosticKey);
    const byCode = Object.fromEntries(
      Object.keys(corpus.expectedDiagnosticSets).map((code) => [
        code,
        result.report.diagnostics.filter((item) => item.code === code).map(diagnosticKey),
      ]),
    );

    for (const [name, expected] of Object.entries(corpus.expectedDiagnosticSets)) {
      const measured = score(byCode[name] ?? [], expected);
      expect(measured, `${name} diagnostic score`).toEqual({
        truePositives: expected.length,
        extras: 0,
        misses: 0,
        precision: 1,
        recall: 1,
      });
    }
    expect(score(actual, Object.values(corpus.expectedDiagnosticSets).flat())).toEqual({
      truePositives: 3,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const drifted = [...corpus.expectedDiagnosticSets['missing-price']!];
    drifted[0] = drifted[0]!.replace('missing-second-price', 'different-model');
    expect(score(byCode['missing-price']!, drifted)).toMatchObject({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });

  it('swaps revision attribution while preserving each revision quantity total', () => {
    const corpus = loadCorpus();
    const forward = estimateTokenScenarios(
      {
        workloadId: corpus.workloadId,
        projections: corpus.projections,
        scenarios: corpus.scenarios,
      },
      corpus.provenance,
    );
    const reversed = estimateTokenScenarios(
      {
        workloadId: corpus.workloadId,
        projections: corpus.projections,
        scenarios: [corpus.scenarios[1], corpus.scenarios[0]],
      },
      corpus.provenance,
    );
    expect(reversed.report.scenarios.map(({ revision }) => revision)).toEqual([
      'rates-v2',
      'rates-v1',
    ]);
    expect(reversed.report.scenarios.map(({ totals }) => totals.totals)).toEqual(
      forward.report.scenarios.map(({ totals }) => totals.totals).reverse(),
    );
    expect(reversed.report.diagnostics).toEqual([
      { code: 'currency-mismatch', model: 'currency-switch', revisions: ['rates-v2', 'rates-v1'] },
      {
        code: 'currency-mismatch',
        model: 'fractional-currency',
        revisions: ['rates-v2', 'rates-v1'],
      },
      { code: 'missing-price', model: 'missing-second-price', revisions: ['rates-v2', 'rates-v1'] },
    ]);
  });
});
