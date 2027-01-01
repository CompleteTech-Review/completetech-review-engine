import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationTables,
  type MigrationTableLossInput,
  type TableIdentity,
} from '../src/migration-table-loss.js';

type Observation = TableIdentity;
type CorpusCase = MigrationTableLossInput & {
  id: string;
  description: string;
  labels: { removedTables: Observation[] };
  withoutRenameLabels?: Observation[];
};
type Corpus = {
  version: number;
  corpusId: string;
  checkerVersion: string;
  scope: string;
  cases: CorpusCase[];
  invalidCases: { id: string; input: MigrationTableLossInput; error: string }[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/migration-table-rename-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredCaseIds = [
  'same-names-cross-schema-move',
  'simultaneous-swap',
  'real-drop-with-mapped-rename',
  'corrected-rename-mapping-and-case',
  'case-sensitive-table-identity',
  'complete-empty-head',
];
const requiredInvalidIds = [
  'incomplete-before-inventory',
  'incomplete-after-inventory',
  'colliding-rename-target',
];

function key(value: Observation): string {
  return JSON.stringify([value.schema, value.table]);
}

function score(expected: readonly Observation[], observed: readonly Observation[]) {
  const remaining = expected.map(key);
  let truePositives = 0;
  for (const item of observed) {
    const index = remaining.indexOf(key(item));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = observed.length - truePositives;
  const falseNegatives = remaining.length;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision:
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : null,
    recall:
      truePositives + falseNegatives ? truePositives / (truePositives + falseNegatives) : null,
  };
}

function observe(input: MigrationTableLossInput): Observation[] {
  return compareMigrationTables(input).diagnostics.map(({ table }) => table);
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.corpusId).toBe('migration-table-rename-corpus-v1');
  expect(corpus.checkerVersion).toBe('1.0.0');
  expect(corpus.scope).toMatch(/fictional/i);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredCaseIds].sort());
  expect(corpus.invalidCases.map(({ id }) => id).sort()).toEqual([...requiredInvalidIds].sort());
  return corpus;
}

describe('migration table rename fictional corpus', () => {
  it('matches independent loss labels one to one and checks migration coordinates', () => {
    const corpus = loadCorpus();
    const allExpected: Observation[] = [];
    const allObserved: Observation[] = [];

    for (const example of corpus.cases) {
      const result = compareMigrationTables(example);
      expect(result.provenance).toEqual({
        validatorVersion: corpus.checkerVersion,
        maxEvidenceLevel: 'static_tool',
      });
      for (const diagnostic of result.diagnostics) {
        expect(diagnostic.sources, `${example.id}: source coordinates`).toEqual(example.sources);
      }
      const observed = result.diagnostics.map(({ table }) => table);
      expect(
        score(example.labels.removedTables, observed),
        `${example.id}: one-to-one losses`,
      ).toEqual({
        truePositives: example.labels.removedTables.length,
        falsePositives: 0,
        falseNegatives: 0,
        precision: example.labels.removedTables.length ? 1 : null,
        recall: example.labels.removedTables.length ? 1 : null,
      });
      allExpected.push(...example.labels.removedTables);
      allObserved.push(...observed);

      if (example.withoutRenameLabels) {
        expect(observe({ ...example, renames: [] })).toEqual(example.withoutRenameLabels);
      }
    }

    expect(score(allExpected, allObserved)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('scores a wrong label and duplicate observation as false positives and misses', () => {
    const corpus = loadCorpus();
    const example = corpus.cases.find(({ id }) => id === 'real-drop-with-mapped-rename')!;
    const observed = observe(example);
    const wrong = [{ schema: 'app', table: 'legacy_queue' }];
    expect(score(wrong, observed)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
    expect(score(example.labels.removedTables, [...observed, ...observed])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 0.5,
      recall: 1,
    });
  });

  it('rejects incomplete inventories and a colliding rename target independently', () => {
    const corpus = loadCorpus();
    for (const invalid of corpus.invalidCases) {
      expect(() => compareMigrationTables(invalid.input), invalid.id).toThrow(invalid.error);
    }
  });
});
