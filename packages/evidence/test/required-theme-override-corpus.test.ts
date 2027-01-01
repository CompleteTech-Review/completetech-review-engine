import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareDesignTokenThemeCoverage,
  type DesignTokenThemeCoverageInput,
  type DesignTokenThemeCoverageDiagnostic,
} from '../src/design-token-theme-coverage.js';

type CorpusCase = DesignTokenThemeCoverageInput & {
  id: string;
  description: string;
  expected: DesignTokenThemeCoverageDiagnostic[];
  unavailable: { theme: string; path: string; reason: string }[];
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  comparatorVersion: string;
  scope: string;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/required-theme-override-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const REQUIRED_CASE_IDS = [
  'required-override-dropped-shared-leaf-paths',
  'required-override-retained-unusable',
  'removed-base-optional-theme-and-other-theme-retains-override',
  'removed-required-theme',
  'incomplete-base-inventory',
  'incomplete-required-theme',
] as const;

function identity(diagnostic: DesignTokenThemeCoverageDiagnostic): string {
  return JSON.stringify([
    diagnostic.code,
    'path' in diagnostic ? diagnostic.path : null,
    diagnostic.theme,
  ]);
}

function scoreOneToOne(
  expected: readonly DesignTokenThemeCoverageDiagnostic[],
  actual: readonly DesignTokenThemeCoverageDiagnostic[],
) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.indexOf(identity(diagnostic));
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
  expect(corpus.corpusId).toBe('required-theme-override-corpus-v1');
  expect(corpus.comparatorVersion).toBe('1.0.0');
  const ids = corpus.cases.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  return corpus;
}

describe('VisualGuard required theme override corpus v1', () => {
  it('matches exact path, theme, and diagnostic kind one to one', () => {
    const corpus = loadCorpus();
    const expected: DesignTokenThemeCoverageDiagnostic[] = [];
    const actual: DesignTokenThemeCoverageDiagnostic[] = [];
    const unavailable: CorpusCase['unavailable'] = [];

    for (const entry of corpus.cases) {
      const {
        id,
        description: _description,
        expected: labels,
        unavailable: unknowns,
        ...input
      } = entry;
      const result = compareDesignTokenThemeCoverage(input);
      if (unknowns.length) {
        expect(result.conclusive, `${id}: incomplete evidence`).toBe(false);
        expect(result.diagnostics, `${id}: no diagnostics from incomplete evidence`).toEqual([]);
        unavailable.push(...unknowns);
        continue;
      }
      expect(result.conclusive, `${id}: complete evidence`).toBe(true);
      const observed = result.diagnostics;
      expect(scoreOneToOne(labels, observed), `${id}: exact labels`).toEqual({
        truePositives: labels.length,
        falsePositives: 0,
        falseNegatives: 0,
        precision: labels.length ? 1 : null,
        recall: labels.length ? 1 : null,
      });
      expected.push(...labels);
      actual.push(...observed);
    }

    expect(scoreOneToOne(expected, actual)).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailable.map(({ reason }) => reason).sort()).toEqual([
      'incomplete-inventory',
      'incomplete-theme-inventory',
    ]);
  });

  it('counts a same-sized expected-theme swap as one false positive and one miss', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find(
      ({ id }) => id === 'required-override-dropped-shared-leaf-paths',
    );
    expect(entry).toBeDefined();
    const swapped = entry!.expected.map((diagnostic) => ({
      ...diagnostic,
      theme: 'high-contrast',
    }));
    const {
      expected: _expected,
      unavailable: _unavailable,
      id: _id,
      description: _description,
      ...input
    } = entry!;
    expect(swapped).toHaveLength(entry!.expected.length);
    expect(scoreOneToOne(swapped, compareDesignTokenThemeCoverage(input).diagnostics)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
  });
});
