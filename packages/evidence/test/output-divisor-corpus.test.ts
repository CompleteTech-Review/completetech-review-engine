import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareModelOutputMultipleOf } from '../src/model-output-multiple-of.js';

type Diagnostic = { code: string; [key: string]: unknown };
interface Case {
  id: string;
  before: unknown;
  after: unknown;
  expected: Diagnostic[];
  expectedStatus?: 'complete' | 'inconclusive';
}
interface Corpus {
  version: number;
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/output-divisor-corpus-v1/corpus.json', import.meta.url),
);
const requiredIds = [
  'seeded-smaller-divisor-excludes-valid-values',
  'nested-divisor-added',
  'nested-and-literal-dotted-paths',
  'true-relaxation',
  'unsupported-enum-interaction',
  'corrected-seeded-revision',
  'independent-clean-changes',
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
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('ModelGuard output divisor corpus v1', () => {
  it('replays every versioned case and scores exact labels once', () => {
    const corpus = loadCorpus();
    const expected: Diagnostic[] = [];
    const actual: Diagnostic[] = [];
    const unscored: string[] = [];

    for (const item of corpus.cases) {
      const result = compareModelOutputMultipleOf(item.before, item.after);
      expect(result.status, `${item.id}: comparison status`).toBe(
        item.expectedStatus ?? 'complete',
      );
      expect(score(result.diagnostics, item.expected), `${item.id}: exact labels`).toEqual({
        truePositives: item.expected.length,
        falsePositives: 0,
        misses: 0,
        precision: item.expected.length ? 1 : null,
        recall: item.expected.length ? 1 : null,
      });
      if (result.status === 'inconclusive') {
        unscored.push(item.id);
        continue;
      }
      expected.push(...item.expected);
      actual.push(...result.diagnostics);
    }

    const measured = score(actual, expected);
    const precision = measured.truePositives / (measured.truePositives + measured.falsePositives);
    const recall = measured.truePositives / (measured.truePositives + measured.misses);
    console.info('ModelGuard output divisor complete-comparison scores', {
      ...measured,
      precision,
      recall,
      unscoredCases: unscored,
    });
    expect(measured).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(precision).toBe(1);
    expect(recall).toBe(1);
    expect(unscored).toEqual(['unsupported-enum-interaction']);
  });

  it('detects a deliberately incorrect expected label', () => {
    const item = loadCorpus().cases.find(
      ({ id }) => id === 'seeded-smaller-divisor-excludes-valid-values',
    )!;
    const result = compareModelOutputMultipleOf(item.before, item.after);
    const wrongLabel = [{ ...item.expected[0]!, path: ['wrongPath'] }];
    expect(score(result.diagnostics, wrongLabel)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
