import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareImportCycleEdgeAdditions,
  IMPORT_CYCLE_EDGE_ADDITIONS_VERSION,
  type ImportCycleEdgeAddition,
  type ImportModule,
} from '../src/import-cycle-edge-additions.js';

type CorpusCase = {
  id: string;
  description: string;
  base: ImportModule[];
  head: ImportModule[];
  labels: ImportCycleEdgeAddition[];
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  checkerVersion: string;
  scope: string;
  cases: CorpusCase[];
  unavailableCases: Array<{ id: string; reason: string; expectedStatus: 'budget_exceeded' }>;
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/cycle-edge-witness-corpus-v1/corpus.json', import.meta.url),
);

function identity(item: ImportCycleEdgeAddition): string {
  return JSON.stringify([item.from, item.to, item.witness]);
}

function scoreOneToOne(
  expected: readonly ImportCycleEdgeAddition[],
  actual: readonly ImportCycleEdgeAddition[],
) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(identity(item));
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
    precision: truePositives / (truePositives + falsePositives),
    recall: truePositives / (truePositives + falseNegatives),
  };
}

function loadCorpus(): Corpus {
  const value = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(value.schemaVersion).toBe(1);
  expect(value.corpusId).toBe('cycle-edge-witness-corpus-v1');
  expect(value.checkerVersion).toBe(IMPORT_CYCLE_EDGE_ADDITIONS_VERSION);
  expect(value.cases.map(({ id }) => id)).toEqual([
    'shortcut-inside-existing-component',
    'acyclic-exit-from-existing-component',
    'pre-existing-back-edge',
    'two-additions-create-cycle-together',
  ]);
  expect(value.unavailableCases.map(({ id }) => id)).toEqual(['work-budget-exhaustion']);
  return value;
}

function expectWitnessesUseHeadEdges(
  result: readonly ImportCycleEdgeAddition[],
  head: ImportModule[],
) {
  const edges = new Set(
    head.flatMap(({ module, imports }) => imports.map((to) => `${module}\0${to}`)),
  );
  for (const addition of result) {
    expect(addition.witness[0]).toBe(addition.from);
    expect(addition.witness[1]).toBe(addition.to);
    expect(addition.witness.at(-1)).toBe(addition.from);
    for (let index = 0; index < addition.witness.length - 1; index++) {
      expect(edges.has(`${addition.witness[index]}\0${addition.witness[index + 1]}`)).toBe(true);
    }
  }
}

describe('cycle edge witness corpus v1', () => {
  it('replays independent directed-edge labels and shuffled adjacency lists', () => {
    const value = loadCorpus();
    for (const example of value.cases) {
      const result = compareImportCycleEdgeAdditions(example);
      expect(result.validatorVersion).toBe(value.checkerVersion);
      expect(result.status).toBe('complete');
      expect(result.additions).toEqual(example.labels);
      expectWitnessesUseHeadEdges(result.additions, example.head);

      const shuffled = compareImportCycleEdgeAdditions({
        base: [...example.base].reverse().map((record) => ({
          ...record,
          imports: [...record.imports].reverse(),
        })),
        head: [...example.head].reverse().map((record) => ({
          ...record,
          imports: [...record.imports].reverse(),
        })),
      });
      expect(shuffled).toEqual(result);
    }
  });

  it('scores exact directed edge witnesses one to one and rejects a wrong label', () => {
    const value = loadCorpus();
    const expected = value.cases.flatMap(({ labels }) => labels);
    const actual = value.cases.flatMap(
      ({ base, head }) => compareImportCycleEdgeAdditions({ base, head }).additions,
    );
    expect(scoreOneToOne(expected, actual)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });

    const wrong = expected.map((item, index) =>
      index === 0 ? { ...item, to: 'wrongTarget' } : item,
    );
    expect(scoreOneToOne(wrong, actual)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 3 / 4,
      recall: 3 / 4,
    });
  });

  it('reports work exhaustion as unavailable instead of scoring partial labels', () => {
    const unavailable = loadCorpus().unavailableCases[0]!;
    const names = Array.from({ length: 1000 }, (_, index) => `m${String(index).padStart(4, '0')}`);
    const base = names.map((module) => ({ module, imports: [] }));
    const head = names.map((module, index) => ({
      module,
      imports: names.slice(index + 1, index + 11),
    }));
    const result = compareImportCycleEdgeAdditions({ base, head });
    expect(result.status).toBe(unavailable.expectedStatus);
    expect(result.additions).toEqual([]);
  });
});
