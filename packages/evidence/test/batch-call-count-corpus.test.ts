import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareLoopQueryBatching } from '../src/loop-query-batching.js';

type Diagnostic = { code: string; [key: string]: unknown };
type Case = {
  id: string;
  itemCount: number | null;
  before: unknown;
  after: unknown;
  expectedStatus: 'complete' | 'inconclusive';
  expected: Diagnostic[];
};
type Corpus = { version: number; cases: Case[] };

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/batch-call-count-corpus-v1/corpus.json', import.meta.url),
);
const requiredIds = [
  'repeated-site-moved-lines-extra-call',
  'two-functions-share-site-name',
  'smaller-batch-same-ceiling',
  'single-read-batch-reduction',
  'unresolved-batch-size',
  'unknown-item-count',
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

function score(actual: readonly Diagnostic[], expected: readonly Diagnostic[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(diagnostic));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return { truePositives, extras, misses };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

function evaluate(item: Case) {
  return compareLoopQueryBatching({
    before: item.before as never,
    after: item.after as never,
    itemCount: item.itemCount,
  });
}

describe('loop query batch call-count corpus v1', () => {
  it('matches every independently labeled identity and call count one to one', () => {
    const corpus = loadCorpus();
    let truePositives = 0;
    let extras = 0;
    let misses = 0;
    let unavailableCases = 0;
    let completeCleanCases = 0;

    for (const item of corpus.cases) {
      const result = evaluate(item);
      expect(result.status, `${item.id}: status`).toBe(item.expectedStatus);
      expect(result.evidenceLevel).toBe('model_inferred');
      const measured = score(result.diagnostics, item.expected);
      expect(measured.extras, `${item.id}: extra diagnostics`).toBe(0);
      expect(measured.misses, `${item.id}: missed labels`).toBe(0);
      if (item.expectedStatus === 'inconclusive') {
        unavailableCases++;
      } else {
        truePositives += measured.truePositives;
        extras += measured.extras;
        misses += measured.misses;
        if (item.expected.length === 0) completeCleanCases++;
      }
    }

    const precisionDenominator = truePositives + extras;
    const recallDenominator = truePositives + misses;
    const precision = truePositives / precisionDenominator;
    const recall = truePositives / recallDenominator;
    console.info('loop query batch call-count corpus scores', {
      truePositives,
      extras,
      misses,
      precision: `${truePositives}/${precisionDenominator}`,
      recall: `${truePositives}/${recallDenominator}`,
      unavailableCases,
      completeCleanCases,
    });
    expect({ truePositives, extras, misses }).toEqual({ truePositives: 3, extras: 0, misses: 0 });
    expect({ precisionDenominator, recallDenominator, precision, recall }).toEqual({
      precisionDenominator: 3,
      recallDenominator: 3,
      precision: 1,
      recall: 1,
    });
    expect(unavailableCases).toBe(2);
    expect(completeCleanCases).toBe(2);
  });

  it('does not let a duplicate diagnostic satisfy a second identity label', () => {
    const item = loadCorpus().cases.find(({ id }) => id === 'two-functions-share-site-name')!;
    const result = evaluate(item);
    expect(item.expected).toHaveLength(2);
    expect(score([result.diagnostics[0]!, result.diagnostics[0]!], item.expected)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
    });
  });
});
