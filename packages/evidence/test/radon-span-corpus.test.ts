import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  projectRadonComplexity,
  type RadonComplexityInput,
  type RadonComplexityViolation,
} from '../src/radon-complexity-evidence.js';

type Label = Pick<
  RadonComplexityViolation,
  | 'path'
  | 'name'
  | 'line'
  | 'column'
  | 'endLine'
  | 'endColumn'
  | 'complexity'
  | 'threshold'
  | 'change'
>;
type CorpusCase = {
  id: string;
  input: RadonComplexityInput;
  expected: Label[];
  unavailable?: string;
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/radon-span-corpus-v1/corpus.json', import.meta.url),
);
const requiredCaseIds = [
  'mixed-span-and-threshold-attribution',
  'corrected-head-reduces-score',
  'parse-failure-and-empty-measurement',
] as const;

function label(observation: RadonComplexityViolation): Label {
  return {
    path: observation.path,
    name: observation.name,
    line: observation.line,
    column: observation.column,
    endLine: observation.endLine,
    endColumn: observation.endColumn,
    complexity: observation.complexity,
    threshold: observation.threshold,
    change: observation.change,
  };
}

function key(value: Label): string {
  return JSON.stringify([
    value.path,
    value.name,
    value.line,
    value.column,
    value.endLine,
    value.endColumn,
    value.complexity,
    value.threshold,
    value.change,
  ]);
}

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = expected.map(key);
  let truePositives = 0;
  for (const found of actual) {
    const index = remaining.indexOf(key(found));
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
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('radon-span-corpus-v1');
  const ids = corpus.cases.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...requiredCaseIds].sort());
  return corpus;
}

describe('Radon span corpus v1', () => {
  it('matches independent score, coordinate, identity, and change labels one to one', () => {
    const corpus = loadCorpus();
    const scoreable = corpus.cases.filter((item) => !item.unavailable);
    const expected = scoreable.flatMap((item) => item.expected);
    const actual: Label[] = [];

    for (const item of scoreable) {
      const result = projectRadonComplexity(item.input);
      expect(result.tool).toEqual({ name: 'radon', version: item.input.radonVersion });
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.threshold).toBe(item.input.threshold);
      const observed = result.violations.map(label);
      expect(score(item.expected, observed), `${item.id}: labels`).toMatchObject({
        falsePositives: 0,
        falseNegatives: 0,
      });
      actual.push(...observed);

      if (item.id === 'mixed-span-and-threshold-attribution') {
        expect(result.violations.map(({ path, name }) => [path, name])).toContainEqual([
          'src/alpha.py',
          'shared_name',
        ]);
        expect(result.violations.map(({ path, name }) => [path, name])).toContainEqual([
          'src/beta.py',
          'shared_name',
        ]);
        expect(
          result.violations.some(({ complexity }) => complexity === item.input.threshold),
        ).toBe(false);
        expect(result.violations.some(({ complexity }) => complexity > item.input.threshold)).toBe(
          true,
        );
      }
    }

    expect(score(expected, actual)).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 3,
      recallDenominator: 3,
      precision: 1,
      recall: 1,
    });
  });

  it('keeps parse errors separate from empty successful reports and recognizes a corrected head', () => {
    const corpus = loadCorpus();
    const corrected = corpus.cases.find(({ id }) => id === 'corrected-head-reduces-score')!;
    const correctedResult = projectRadonComplexity(corrected.input);
    expect(correctedResult.violations).toEqual([]);
    expect(correctedResult.measuredFiles).toEqual(['src/alpha.py']);

    const mixed = corpus.cases.find(({ id }) => id === 'parse-failure-and-empty-measurement')!;
    const result = projectRadonComplexity(mixed.input);
    expect(result.parsingErrors).toEqual([
      { path: 'src/broken.py', error: 'synthetic parse failure' },
    ]);
    expect(result.measuredFiles).toEqual(['src/empty.py']);
    expect(result.violations).toEqual([]);
    expect(mixed.expected).toEqual([]);
  });

  it('counts an altered label as both an extra and a miss', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(({ id }) => id === 'mixed-span-and-threshold-attribution')!;
    const observed = projectRadonComplexity(item.input).violations.map(label);
    const wrong = [{ ...item.expected[0]!, complexity: item.expected[0]!.complexity + 1 }];
    expect(score(wrong, observed)).toMatchObject({
      truePositives: 0,
      falsePositives: 3,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
  });
});
