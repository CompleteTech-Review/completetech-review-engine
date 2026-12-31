import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationViewOutputs,
  type MigrationViewOutputDeltaDiagnostic,
  type MigrationViewOutputDeltaInput,
} from '../src/migration-view-output-delta.js';

type CorpusCase = MigrationViewOutputDeltaInput & {
  id: string;
  description: string;
  expected: MigrationViewOutputDeltaDiagnostic[];
  unresolved?: string;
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
    '../../../fixtures/evaluation/view-projection-contract-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const REQUIRED_CASE_IDS = [
  'mixed-removal-type-and-relative-reorder',
  'ordinal-shift-preserves-relative-order',
  'same-view-name-isolated-by-schema',
  'corrected-migration',
  'incomplete-projection-unresolved',
] as const;

function diagnosticIdentity(diagnostic: MigrationViewOutputDeltaDiagnostic): string {
  return JSON.stringify(diagnostic);
}

function scoreOneToOne(
  expected: readonly MigrationViewOutputDeltaDiagnostic[],
  actual: readonly MigrationViewOutputDeltaDiagnostic[],
) {
  const remaining = expected.map(diagnosticIdentity);
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.indexOf(diagnosticIdentity(diagnostic));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    falseNegatives: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('view-projection-contract-corpus-v1');
  expect(corpus.checkerVersion).toBe('1.0.0');
  expect(corpus.scope).toMatch(/incomplete projections are tracked as unresolved/i);
  const ids = corpus.cases.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  expect(corpus.cases.filter(({ unresolved }) => unresolved)).toHaveLength(1);
  return corpus;
}

describe('migration view projection contract corpus v1', () => {
  it('matches exact output diagnostics one to one and scores only complete projections', () => {
    const corpus = loadCorpus();
    const expectedAll: MigrationViewOutputDeltaDiagnostic[] = [];
    const actualAll: MigrationViewOutputDeltaDiagnostic[] = [];

    for (const entry of corpus.cases) {
      const { id, description: _description, expected, unresolved, ...input } = entry;
      if (unresolved) {
        expect(() => compareMigrationViewOutputs(input), id).toThrow(unresolved);
        continue;
      }
      const actual = compareMigrationViewOutputs(input).diagnostics;
      expect(scoreOneToOne(expected, actual), `${id}: exact diagnostics`).toEqual({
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
      truePositives: 5,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts correct column names attributed to the wrong schema as a miss and an extra', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find(({ id }) => id === 'same-view-name-isolated-by-schema');
    expect(entry).toBeDefined();
    const actual = compareMigrationViewOutputs(entry!).diagnostics;
    const wrongSchema = actual.map((diagnostic, index) =>
      index === 0
        ? { ...diagnostic, view: { ...diagnostic.view, schema: 'not_alpha' } }
        : diagnostic,
    );

    expect(scoreOneToOne(entry!.expected, wrongSchema)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
