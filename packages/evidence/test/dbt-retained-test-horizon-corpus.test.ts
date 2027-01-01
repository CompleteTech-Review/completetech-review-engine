import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareDbtTestTimeWindows } from '../src/dbt-test-time-window.js';

type Finding = {
  code: 'retention-window-uncovered';
  source_id: string;
  check_id: string;
  test_id: string;
  newly_uncovered_minutes: number;
  before_covered_minutes: number;
  after_covered_minutes: number;
  retention_minutes: number;
  evidenceLevel: 'model_inferred';
};
type Diagnostic = {
  code: string;
  source_id: string;
  test_id: string;
  evidenceLevel: 'model_inferred';
};
type Case = {
  id: string;
  head: 'seeded' | 'clean' | 'inconclusive';
  before: Parameters<typeof compareDbtTestTimeWindows>[0]['before'];
  after: Parameters<typeof compareDbtTestTimeWindows>[0]['after'];
  expected: Finding[];
  expectedDiagnostics?: Diagnostic[];
};
type Corpus = { version: number; cases: Case[] };

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/dbt-retained-test-horizon-v1/corpus.json', import.meta.url),
);
const requiredIds = [
  'seeded-unit-normalization-and-identity-scoped-overlap',
  'clean-retention-reduction-removes-gap',
  'clean-unchanged-historical-shortfall',
  'inconclusive-unknown-inherited-filter',
];

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

function score(actual: readonly Finding[], expected: readonly Finding[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const finding of actual) {
    const index = remaining.findIndex((item) => canonical(item) === canonical(finding));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    falseNegatives: remaining.length,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('dbt retained test horizon corpus v1', () => {
  it('replays labeled intervals and scores exact one-to-one matches', () => {
    const totals = { truePositives: 0, falsePositives: 0, falseNegatives: 0 };
    let cleanFalsePositives = 0;
    let inconclusiveCases = 0;
    for (const item of loadCorpus().cases) {
      const result = compareDbtTestTimeWindows({ before: item.before, after: item.after });
      expect(result.evidenceLevel, item.id).toBe('model_inferred');
      expect(result.findings, `${item.id}: exact findings`).toEqual(item.expected);
      expect(result.diagnostics, `${item.id}: diagnostics`).toEqual(item.expectedDiagnostics ?? []);
      const measured = score(result.findings, item.expected);
      if (item.head === 'inconclusive') {
        inconclusiveCases++;
        expect(result.findings, item.id).toEqual([]);
      } else {
        totals.truePositives += measured.truePositives;
        totals.falsePositives += measured.falsePositives;
        totals.falseNegatives += measured.falseNegatives;
        if (item.head === 'clean') cleanFalsePositives += measured.falsePositives;
      }
    }
    const precision = totals.truePositives / (totals.truePositives + totals.falsePositives);
    const recall = totals.truePositives / (totals.truePositives + totals.falseNegatives);
    console.info('dbt retained test horizon corpus scores', {
      ...totals,
      precision,
      recall,
      cleanFalsePositives,
      inconclusiveCases,
    });
    expect(totals).toEqual({ truePositives: 1, falsePositives: 0, falseNegatives: 0 });
    expect(precision).toBe(1);
    expect(recall).toBe(1);
    expect(cleanFalsePositives).toBe(0);
    expect(inconclusiveCases).toBe(1);
  });

  it('counts duplicate expected intervals one to one', () => {
    const item = loadCorpus().cases.find(({ head }) => head === 'seeded')!;
    const result = compareDbtTestTimeWindows({ before: item.before, after: item.after });
    expect(score(result.findings, [...item.expected, ...item.expected])).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 1,
    });
  });
});
