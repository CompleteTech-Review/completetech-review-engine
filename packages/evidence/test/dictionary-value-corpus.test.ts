import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareModelOutputMapValues } from '../src/model-output-map-values.js';

type DiagnosticLabel = {
  code: 'changed-map-value-type' | 'map-became-unconstrained';
  path: string[];
  beforeType: string;
  afterType?: string;
};
interface CorpusCase {
  id: string;
  before: unknown;
  after: unknown;
  status: 'complete' | 'inconclusive';
  expected: DiagnosticLabel[];
}
interface Corpus {
  version: number;
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/dictionary-value-corpus-v1/corpus.json', import.meta.url),
);
const requiredCaseIds = [
  'response-dictionaries-and-dotted-segments',
  'removed-additional-properties-value-schema',
  'newly-closed-dictionary',
  'declared-field-changes-alongside-unchanged-map',
  'reference-makes-whole-pair-inconclusive',
  'pattern-properties-make-whole-pair-inconclusive',
];

function labelDiagnostic(diagnostic: {
  code: string;
  path?: readonly string[];
  beforeType?: string;
  afterType?: string;
}): DiagnosticLabel | null {
  if (diagnostic.code === 'inconclusive' || diagnostic.path === undefined) return null;
  if (diagnostic.code === 'changed-map-value-type') {
    if (diagnostic.beforeType === undefined || diagnostic.afterType === undefined) return null;
    return {
      code: diagnostic.code,
      path: [...diagnostic.path],
      beforeType: diagnostic.beforeType,
      afterType: diagnostic.afterType,
    };
  }
  if (diagnostic.code === 'map-became-unconstrained' && diagnostic.beforeType !== undefined) {
    return {
      code: diagnostic.code,
      path: [...diagnostic.path],
      beforeType: diagnostic.beforeType,
    };
  }
  return null;
}

function score(expected: readonly DiagnosticLabel[], actual: readonly DiagnosticLabel[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex(
      (label) => JSON.stringify(label) === JSON.stringify(observation),
    );
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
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
  expect(corpus.cases.map((item) => item.id).sort()).toEqual([...requiredCaseIds].sort());
  expect(new Set(corpus.cases.map((item) => item.id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('ModelGuard dictionary value corpus v1', () => {
  it('replays exact diagnostic labels and keeps unsupported pairs out of scoring', () => {
    const corpus = loadCorpus();
    const expected: DiagnosticLabel[] = [];
    const actual: DiagnosticLabel[] = [];

    for (const item of corpus.cases) {
      const result = compareModelOutputMapValues(item.before, item.after);
      expect(result.status, item.id).toBe(item.status);
      if (item.status === 'inconclusive') {
        expect(result.diagnostics, item.id).toEqual([
          { code: 'inconclusive', evidenceLevel: 'model_inferred' },
        ]);
        expect(item.expected, `${item.id}: inconclusive labels cannot be scored`).toEqual([]);
        continue;
      }

      const observations = result.diagnostics.map((diagnostic) => labelDiagnostic(diagnostic));
      expect(
        observations.every((label) => label !== null),
        item.id,
      ).toBe(true);
      const labels = observations.filter((label): label is DiagnosticLabel => label !== null);
      expect(score(item.expected, labels), item.id).toEqual({
        truePositives: item.expected.length,
        falsePositives: 0,
        misses: 0,
        precision: item.expected.length ? 1 : null,
        recall: item.expected.length ? 1 : null,
      });
      expected.push(...item.expected);
      actual.push(...labels);
    }

    expect(score(expected, actual)).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('rejects an independently wrong path label in one-to-one scoring', () => {
    const item = loadCorpus().cases.find(
      (candidate) => candidate.id === 'response-dictionaries-and-dotted-segments',
    )!;
    const result = compareModelOutputMapValues(item.before, item.after);
    const labels = result.diagnostics.map((diagnostic) => labelDiagnostic(diagnostic)!);
    const wrongLabel = [{ ...item.expected[0]!, path: ['response', 'wrong'] }];
    expect(score(wrongLabel, labels)).toEqual({
      truePositives: 0,
      falsePositives: 2,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
