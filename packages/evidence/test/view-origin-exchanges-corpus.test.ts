import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationViewColumnOriginDrift,
  type MigrationViewColumnOriginDriftInput,
  type RewiredViewOutputDiagnostic,
} from '../src/migration-view-column-origin-drift.js';

type Label = Pick<
  RewiredViewOutputDiagnostic,
  'code' | 'view' | 'output' | 'ordinal' | 'previousOrigin' | 'nextOrigin'
>;
type CorpusCase = {
  id: string;
  description: string;
  before: MigrationViewColumnOriginDriftInput['before'];
  after: MigrationViewColumnOriginDriftInput['after'];
  expected: Label[];
  score?: boolean;
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  checkerVersion: string;
  scope: string;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/view-origin-exchanges-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'same-typed-output-exchange',
  'same-relation-names-two-schemas',
  'display-rename-stable-identities',
  'computed-output-change',
  'unrelated-view-same-output-names',
  'incomplete-view-inventory',
];

const identity = (label: Label) => JSON.stringify(label);

function scoreOneToOne(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const candidate of actual) {
    const index = remaining.indexOf(identity(candidate));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('view-origin-exchanges-corpus-v1');
  expect(corpus.checkerVersion).toBe('1.0.0');
  const ids = corpus.cases.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...requiredIds].sort());
  return corpus;
}

function observe(input: MigrationViewColumnOriginDriftInput): Label[] {
  return compareMigrationViewColumnOriginDrift(input).diagnostics.map(
    ({ code, view, output, ordinal, previousOrigin, nextOrigin }) => ({
      code,
      view,
      output,
      ordinal,
      previousOrigin,
      nextOrigin,
    }),
  );
}

describe('view origin exchange corpus v1', () => {
  it('matches hand labels one to one and measures precision and recall', () => {
    const corpus = loadCorpus();
    const expectedAll: Label[] = [];
    const actualAll: Label[] = [];

    for (const entry of corpus.cases) {
      const { id, description: _description, expected, score = true, ...input } = entry;
      if (!score) {
        expect(() => observe(input), id).toThrow('incomplete inventory');
        continue;
      }
      const actual = observe(input);
      expect(scoreOneToOne(expected, actual), `${id}: exact labels`).toEqual({
        truePositives: expected.length,
        falsePositives: 0,
        falseNegatives: 0,
        precision: expected.length ? 1 : null,
        recall: expected.length ? 1 : null,
      });
      expectedAll.push(...expected);
      actualAll.push(...actual);
    }

    expect(scoreOneToOne(expectedAll, actualAll)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('makes a perturbed expected source identity lower both scores', () => {
    const entry = loadCorpus().cases.find(({ id }) => id === 'same-typed-output-exchange');
    expect(entry).toBeDefined();
    const { expected, ...input } = entry!;
    const perturbed = expected.map((label, index) =>
      index === 0
        ? { ...label, previousOrigin: { ...label.previousOrigin, columnId: 'wrong-column-id' } }
        : label,
    );
    expect(scoreOneToOne(perturbed, observe(input))).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
