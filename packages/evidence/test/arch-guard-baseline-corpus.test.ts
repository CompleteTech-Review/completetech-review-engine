import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareImportCycles,
  type ImportCycle,
  type ImportModule,
} from '../src/import-cycle-delta.js';

interface CorpusCase {
  id: string;
  description: string;
  input: {
    base: ImportModule[];
    head: ImportModule[];
  };
  expected: {
    new: string[][];
    existing: string[][];
  };
}

interface Corpus {
  version: number;
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/arch-guard-baseline-v1/corpus.json', import.meta.url),
);

const REQUIRED_CASE_IDS = [
  'new-beside-existing',
  'merged-existing',
  'corrected-head',
  'existing-only',
  'self-import',
  'existing-self-import',
  'clean-dag',
] as const;

const componentKey = (members: readonly string[]) => JSON.stringify([...members].sort());

function assertRequiredCases(cases: readonly CorpusCase[], requiredIds: readonly string[]): void {
  if (cases.length === 0) throw new Error('corpus must not be empty');
  const ids = cases.map((item) => item.id);
  if (new Set(ids).size !== ids.length) throw new Error('corpus contains duplicate case IDs');
  const sortedIds = [...ids].sort();
  const expectedIds = [...requiredIds].sort();
  if (JSON.stringify(sortedIds) !== JSON.stringify(expectedIds)) {
    throw new Error(`corpus case mismatch: expected ${expectedIds.join(', ')}`);
  }
}

function buildAdjacency(modules: readonly ImportModule[]): Map<string, Set<string>> {
  const adjacency = new Map<string, Set<string>>();
  for (const record of modules) {
    adjacency.set(record.module, new Set(record.imports));
  }
  return adjacency;
}

function verifyWitness(cycle: ImportCycle, head: readonly ImportModule[]): void {
  const sorted = [...cycle.modules].sort();
  expect(cycle.modules, 'component members must be sorted').toEqual(sorted);
  expect(new Set(cycle.modules).size, 'component members must be unique').toBe(
    cycle.modules.length,
  );
  expect(cycle.witness.length, 'witness must contain at least one edge').toBeGreaterThanOrEqual(2);
  expect(cycle.witness[0], 'witness must close a cycle').toBe(
    cycle.witness[cycle.witness.length - 1],
  );
  const memberSet = new Set(cycle.modules);
  const adjacency = buildAdjacency(head);
  for (const node of cycle.witness) {
    expect(memberSet.has(node), `witness node ${node} must belong to component`).toBe(true);
  }
  for (let i = 0; i < cycle.witness.length - 1; i++) {
    const from = cycle.witness[i]!;
    const to = cycle.witness[i + 1]!;
    expect(
      adjacency.get(from)?.has(to),
      `witness edge ${from} -> ${to} must exist in supplied head graph`,
    ).toBe(true);
  }
}

// One-to-one multiset matching: each expected label can be consumed at most once.
function score(actual: readonly string[], expected: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(item);
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  assertRequiredCases(corpus.cases, REQUIRED_CASE_IDS);
  return corpus;
}

describe('ArchGuard baseline corpus v1', () => {
  it('runs every independently labeled case, verifies witnesses, and scores new vs existing separately', () => {
    const corpus = loadCorpus();
    const allNewActual: string[] = [];
    const allNewExpected: string[] = [];
    const allExistingActual: string[] = [];
    const allExistingExpected: string[] = [];

    for (const item of corpus.cases) {
      const result = compareImportCycles(item.input);
      expect(result.evidenceCeiling, `${item.id}: evidence ceiling`).toBe('static_tool');
      expect(Object.keys(result).sort(), `${item.id}: no architectural verdicts`).toEqual([
        'cycles',
        'evidenceCeiling',
        'validatorVersion',
      ]);

      for (const cycle of result.cycles) {
        verifyWitness(cycle, item.input.head);
      }

      const newActual = result.cycles
        .filter((cycle) => cycle.status === 'new')
        .map((cycle) => componentKey(cycle.modules));
      const newExpected = item.expected.new.map(componentKey);
      const newCaseScore = score(newActual, newExpected);
      expect(newCaseScore.extras, `${item.id}: unexpected new cycles`).toBe(0);
      expect(newCaseScore.misses, `${item.id}: missed new cycles`).toBe(0);

      const existingActual = result.cycles
        .filter((cycle) => cycle.status === 'existing')
        .map((cycle) => componentKey(cycle.modules));
      const existingExpected = item.expected.existing.map(componentKey);
      const existingCaseScore = score(existingActual, existingExpected);
      expect(existingCaseScore.extras, `${item.id}: unexpected existing cycles`).toBe(0);
      expect(existingCaseScore.misses, `${item.id}: missed existing cycles`).toBe(0);

      allNewActual.push(...newActual);
      allNewExpected.push(...newExpected);
      allExistingActual.push(...existingActual);
      allExistingExpected.push(...existingExpected);
    }

    const newScores = score(allNewActual, allNewExpected);
    const existingScores = score(allExistingActual, allExistingExpected);
    console.info('arch-guard new cycle scores', newScores);
    console.info('arch-guard existing cycle scores', existingScores);

    expect(newScores).toEqual({
      truePositives: 3,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(existingScores).toEqual({
      truePositives: 3,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('rejects missing, empty, or duplicate cases', () => {
    const corpus = loadCorpus();
    expect(() => assertRequiredCases(corpus.cases.slice(1), REQUIRED_CASE_IDS)).toThrow(
      'corpus case mismatch',
    );
    expect(() => assertRequiredCases([], REQUIRED_CASE_IDS)).toThrow('corpus must not be empty');
    expect(() =>
      assertRequiredCases([...corpus.cases, corpus.cases[0]!], REQUIRED_CASE_IDS),
    ).toThrow('duplicate case IDs');
  });

  it('detects a changed label and consumes duplicate components only once', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find((candidate) => candidate.id === 'new-beside-existing')!;
    const result = compareImportCycles(item.input);
    const newActual = result.cycles
      .filter((cycle) => cycle.status === 'new')
      .map((cycle) => componentKey(cycle.modules));
    const existingActual = result.cycles
      .filter((cycle) => cycle.status === 'existing')
      .map((cycle) => componentKey(cycle.modules));

    // A changed expected label must produce both an extra and a miss.
    const changedLabel = [componentKey(['@acme/billing', '@acme/wrong-package'])];
    expect(score(newActual, changedLabel)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });

    // A duplicate actual component cannot match the same label twice.
    const expected = item.expected.new.map(componentKey);
    expect(score([...newActual, ...newActual], expected)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });

    // An existing cycle carried forward must never pass as a new regression.
    expect(score(existingActual, [])).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 0,
      precision: 0,
      recall: null,
    });
  });
});
