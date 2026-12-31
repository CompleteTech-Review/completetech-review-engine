import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationViewDependencies,
  type MigrationViewDependencyInput,
} from '../src/migration-view-dependencies.js';

type Label = {
  view: { schema: string; view: string };
  column: { schema: string; table: string; column: string };
};
type CorpusCase = MigrationViewDependencyInput & {
  id: string;
  description: string;
  expected: Label[];
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  checkerVersion: string;
  scope: string;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/view-dependency-corpus-v1/corpus.json', import.meta.url),
);
const REQUIRED_CASE_IDS = [
  'shared-removed-column',
  'explicit-rename-continuity',
  'removed-view',
  'view-rewired-to-survivor',
  'identical-view-names-across-schemas',
  'removed-column-without-retained-view-edge',
] as const;
function labelIdentity(label: Label): string {
  return JSON.stringify([
    label.view.schema,
    label.view.view,
    label.column.schema,
    label.column.table,
    label.column.column,
  ]);
}

function scoreOneToOne(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = expected.map(labelIdentity);
  let truePositives = 0;
  for (const label of actual) {
    const index = remaining.indexOf(labelIdentity(label));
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
  expect(corpus.corpusId).toBe('view-dependency-corpus-v1');
  expect(corpus.checkerVersion).toBe('1.0.0');
  expect(corpus.scope).toMatch(/incomplete inventories are checked separately/i);
  const ids = corpus.cases.map((entry) => entry.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  for (const entry of corpus.cases) {
    for (const label of entry.expected) expect(label.view.schema).toBeTruthy();
  }
  return corpus;
}

function observe(input: MigrationViewDependencyInput): Label[] {
  return compareMigrationViewDependencies(input).diagnostics.map(({ view, column }) => ({
    view,
    column,
  }));
}

describe('migration view dependency corpus v1', () => {
  it('matches exact retained-view and missing-column labels one to one', () => {
    const corpus = loadCorpus();
    const expectedAll: Label[] = [];
    const actualAll: Label[] = [];

    for (const entry of corpus.cases) {
      const { id, description: _description, expected, ...input } = entry;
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
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('detects an independently wrong exact label as one false positive and one miss', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find((item) => item.id === 'shared-removed-column');
    expect(entry).toBeDefined();
    const { id: _id, description: _description, expected, ...input } = entry!;
    const wrong = expected.map((label, index) =>
      index === 0 ? { ...label, column: { ...label.column, column: 'wrong_column' } } : label,
    );

    expect(scoreOneToOne(wrong, observe(input))).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('rejects incomplete column and dependency inventories outside clean-case scoring', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find((item) => item.id === 'shared-removed-column');
    expect(entry).toBeDefined();
    const { id: _id, description: _description, expected: _expected, ...input } = entry!;

    expect(() =>
      compareMigrationViewDependencies({
        ...input,
        before: { ...input.before, complete: false },
      }),
    ).toThrow('incomplete inventory');
    expect(() =>
      compareMigrationViewDependencies({
        ...input,
        after: { ...input.after, complete: false },
      }),
    ).toThrow('incomplete inventory');
    expect(() =>
      compareMigrationViewDependencies({
        ...input,
        beforeDependencies: { ...input.beforeDependencies, complete: false },
      }),
    ).toThrow('incomplete dependency inventory');
    expect(() =>
      compareMigrationViewDependencies({
        ...input,
        afterDependencies: { ...input.afterDependencies, complete: false },
      }),
    ).toThrow('incomplete dependency inventory');
  });
});
