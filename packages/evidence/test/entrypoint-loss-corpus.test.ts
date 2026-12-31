import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareImportEntrypointReachability,
  IMPORT_ENTRYPOINT_REACHABILITY_VERSION,
  type ImportModule,
  type RemovedImportEdge,
} from '../src/import-entrypoint-reachability.js';

type ExpectedDelta = {
  caseId: string;
  module: string;
  previousWitness: string[];
  firstRemovedEdge: RemovedImportEdge;
};

type CorpusCase = {
  id: string;
  description: string;
  entrypoints: string[];
  base: ImportModule[];
  head: ImportModule[];
  expected: ExpectedDelta[];
};

type InvalidCorpusCase = {
  id: string;
  description: string;
  entrypoints: string[];
  base: ImportModule[];
  head: ImportModule[];
  expectedError: string;
};

type Corpus = {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  checkerVersion: string;
  scope: string;
  cases: CorpusCase[];
  invalidCases: InvalidCorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/entrypoint-loss-corpus-v1/corpus.json', import.meta.url),
);

const REQUIRED_CASE_IDS = [
  'cyclic-component-disconnected',
  'second-entry-preserves-access',
  'intermediate-module-deleted',
  'clean-reordering',
  'pre-existing-disconnected-modules',
] as const;

const REQUIRED_INVALID_CASE_IDS = ['unresolved-head-import'] as const;

function identity(item: ExpectedDelta): string {
  return JSON.stringify([
    item.caseId,
    item.module,
    item.previousWitness,
    item.firstRemovedEdge.source,
    item.firstRemovedEdge.target,
  ]);
}

function scoreOneToOne(expected: readonly ExpectedDelta[], actual: readonly ExpectedDelta[]) {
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

function shuffleDeterministic<T>(items: readonly T[], seed: number): T[] {
  const copy = [...items];
  let state = seed >>> 0;
  for (let i = copy.length - 1; i > 0; i--) {
    state = (state * 1664525 + 1013904223) >>> 0;
    const j = state % (i + 1);
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return copy;
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('entrypoint-loss-corpus-v1');
  expect(corpus.agentId).toBe('archguard');
  expect(corpus.checkerVersion).toBe(IMPORT_ENTRYPOINT_REACHABILITY_VERSION);
  expect(corpus.scope).toMatch(/runtime reachability.*excluded/i);

  const ids = corpus.cases.map((entry) => entry.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  for (const entry of corpus.cases) {
    for (const label of entry.expected) {
      expect(label.caseId).toBe(entry.id);
    }
  }

  const invalidIds = corpus.invalidCases.map((entry) => entry.id);
  expect(new Set(invalidIds).size).toBe(invalidIds.length);
  expect([...invalidIds].sort()).toEqual([...REQUIRED_INVALID_CASE_IDS].sort());
  return corpus;
}

function observe(caseId: string, result: ReturnType<typeof compareImportEntrypointReachability>) {
  return result.unreachableModules.map((delta) => ({
    caseId,
    module: delta.module,
    previousWitness: [...delta.previousWitness],
    firstRemovedEdge: { ...delta.firstRemovedEdge },
  }));
}

describe('ArchGuard entrypoint-loss corpus v1', () => {
  it('requires stable case IDs and matches independently authored labels one to one', () => {
    const corpus = loadCorpus();
    const expectedAll: ExpectedDelta[] = [];
    const actualAll: ExpectedDelta[] = [];

    for (const entry of corpus.cases) {
      const result = compareImportEntrypointReachability({
        base: entry.base,
        head: entry.head,
        entrypoints: entry.entrypoints,
      });
      expect(result.validatorVersion).toBe(IMPORT_ENTRYPOINT_REACHABILITY_VERSION);
      expect(result.evidenceCeiling).toBe('static_tool');
      expect(JSON.stringify(result).toLowerCase()).not.toContain('dead');
      expect(JSON.stringify(result).toLowerCase()).not.toContain('runtime');

      const actual = observe(entry.id, result);
      expect(scoreOneToOne(entry.expected, actual), entry.id).toEqual({
        truePositives: entry.expected.length,
        falsePositives: 0,
        falseNegatives: 0,
        precisionDenominator: entry.expected.length,
        recallDenominator: entry.expected.length,
        precision: entry.expected.length ? 1 : null,
        recall: entry.expected.length ? 1 : null,
      });
      expectedAll.push(...entry.expected);
      actualAll.push(...actual);
    }

    expect(scoreOneToOne(expectedAll, actualAll)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 4,
      recallDenominator: 4,
      precision: 1,
      recall: 1,
    });
  });

  it('produces deterministic labels after shuffling records, edges, and entrypoints without mutating inputs', () => {
    const corpus = loadCorpus();
    for (const [caseIndex, entry] of corpus.cases.entries()) {
      const input = {
        base: structuredClone(entry.base),
        head: structuredClone(entry.head),
        entrypoints: [...entry.entrypoints],
      };
      const before = structuredClone(input);
      const baseline = compareImportEntrypointReachability(input);
      expect(input).toEqual(before);

      const shuffled = {
        base: shuffleDeterministic(input.base, 100 + caseIndex).map((record, idx) => ({
          module: record.module,
          imports: shuffleDeterministic(record.imports, 200 + caseIndex * 31 + idx),
        })),
        head: shuffleDeterministic(input.head, 300 + caseIndex).map((record, idx) => ({
          module: record.module,
          imports: shuffleDeterministic(record.imports, 400 + caseIndex * 31 + idx),
        })),
        entrypoints: shuffleDeterministic(input.entrypoints, 500 + caseIndex),
      };
      expect(compareImportEntrypointReachability(shuffled), entry.id).toEqual(baseline);
    }
  });

  it('scores a changed label as one miss and one extra observation', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find((item) => item.id === 'cyclic-component-disconnected');
    expect(entry).toBeDefined();
    const actual = observe(
      entry!.id,
      compareImportEntrypointReachability({
        base: entry!.base,
        head: entry!.head,
        entrypoints: entry!.entrypoints,
      }),
    );
    const alteredLabels = entry!.expected.map((item, idx) =>
      idx === 0
        ? {
            ...item,
            firstRemovedEdge: { source: 'src/entry.ts', target: 'src/cycle-b.ts' },
          }
        : item,
    );
    expect(scoreOneToOne(alteredLabels, actual)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 1,
      precisionDenominator: 3,
      recallDenominator: 3,
      precision: 2 / 3,
      recall: 2 / 3,
    });
  });

  it('rejects unresolved import input separately from scored precision and recall', () => {
    const corpus = loadCorpus();
    for (const invalid of corpus.invalidCases) {
      expect(
        () =>
          compareImportEntrypointReachability({
            base: invalid.base,
            head: invalid.head,
            entrypoints: invalid.entrypoints,
          }),
        invalid.id,
      ).toThrow(invalid.expectedError);
    }
  });
});
