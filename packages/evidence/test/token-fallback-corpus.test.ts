import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DESIGN_TOKEN_FALLBACKS_VERSION,
  evaluateDesignTokenFallbacks,
  type DesignTokenFallbackInput,
  type DesignTokenFallbackResult,
} from '../src/design-token-fallbacks.js';

type Coordinate = { theme: string; file: string; line: number; key: string };
type ExhaustedLabel = Coordinate;
type SelectionLabel = Coordinate & {
  status: 'fallback' | 'literal-fallback';
  fallbackIndex: number;
  reference?: string;
};
type CorpusCase = {
  id: string;
  before: { themes: DesignTokenFallbackInput['themes'] };
  after: { themes: DesignTokenFallbackInput['themes'] };
  usages: DesignTokenFallbackInput['usages'];
  expectedExhausted: ExhaustedLabel[];
  expectedSelections: SelectionLabel[];
  expectedPrimary: Coordinate[];
  expectedUncertain: Coordinate[];
};
type Corpus = { version: number; corpusId: string; evaluatorVersion: string; cases: CorpusCase[] };

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/token-fallback-corpus-v1/corpus.json', import.meta.url),
);
const requiredCaseIds = ['paired-theme-removal-and-ordered-fallbacks'];

function coordinate(result: Coordinate): string {
  return JSON.stringify([result.theme, result.file, result.line, result.key]);
}

function sameCoordinate(left: Coordinate, right: Coordinate): boolean {
  return coordinate(left) === coordinate(right);
}

function scoreOneToOne(expected: readonly Coordinate[], actual: readonly Coordinate[]) {
  const remaining = expected.map(coordinate);
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(coordinate(observation));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  const totalPredicted = truePositives + falsePositives;
  const totalExpected = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: totalPredicted ? truePositives / totalPredicted : null,
    recall: totalExpected ? truePositives / totalExpected : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.corpusId).toBe('token-fallback-corpus-v1');
  expect(corpus.evaluatorVersion).toBe(DESIGN_TOKEN_FALLBACKS_VERSION);
  const ids = corpus.cases.map((item) => item.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...requiredCaseIds].sort());
  return corpus;
}

function at(results: readonly DesignTokenFallbackResult[], label: Coordinate) {
  return results.find((result) => sameCoordinate(result, label));
}

describe('design token fallback corpus v1', () => {
  it('replays paired theme edits and scores exhausted coordinates one to one', () => {
    const corpus = loadCorpus();
    const expected: ExhaustedLabel[] = [];
    const actual: ExhaustedLabel[] = [];
    const uncertain: Coordinate[] = [];

    for (const item of corpus.cases) {
      const before = evaluateDesignTokenFallbacks({
        themes: item.before.themes,
        usages: item.usages,
      });
      const after = evaluateDesignTokenFallbacks({
        themes: item.after.themes,
        usages: item.usages,
      });
      expect(before.evaluatorVersion).toBe(corpus.evaluatorVersion);
      expect(after.evaluatorVersion).toBe(corpus.evaluatorVersion);

      for (const usage of item.usages) {
        const beforeResult = at(before.results, usage);
        expect(beforeResult, `${item.id}: missing baseline ${coordinate(usage)}`).toBeDefined();
        if (usage.theme === 'light' || usage.theme === 'dark') {
          expect(beforeResult?.status, `${item.id}: retained primary before edit`).toBe('primary');
        }
      }

      const exhausted = after.results.filter((result) => result.status === 'exhausted');
      const labels = exhausted.map(({ theme, file, line, key }) => ({ theme, file, line, key }));
      expect(scoreOneToOne(item.expectedExhausted, labels), `${item.id}: exhausted labels`).toEqual(
        {
          truePositives: item.expectedExhausted.length,
          falsePositives: 0,
          falseNegatives: 0,
          precision: 1,
          recall: 1,
        },
      );

      for (const selection of item.expectedSelections) {
        const result = at(after.results, selection);
        expect(result, `${item.id}: selected fallback at ${coordinate(selection)}`).toMatchObject(
          selection,
        );
      }
      for (const primary of item.expectedPrimary) {
        expect(at(after.results, primary)?.status, `${item.id}: unaffected primary`).toBe(
          'primary',
        );
      }
      for (const label of item.expectedUncertain) {
        expect(at(after.results, label)?.status, `${item.id}: uncertain evidence`).toBe(
          'uncertain',
        );
      }

      expected.push(...item.expectedExhausted);
      actual.push(...labels);
      uncertain.push(...item.expectedUncertain);
    }

    expect(scoreOneToOne(expected, actual)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(uncertain).toHaveLength(3);
  });

  it('counts a deliberately wrong coordinate as a false positive and a miss', () => {
    const item = loadCorpus().cases[0]!;
    const result = evaluateDesignTokenFallbacks({ themes: item.after.themes, usages: item.usages });
    const actual = result.results
      .filter((entry) => entry.status === 'exhausted')
      .map(({ theme, file, line, key }) => ({ theme, file, line, key }));
    const wrong = [{ ...item.expectedExhausted[0]!, theme: 'wrong-theme' }, ...actual.slice(1)];
    expect(scoreOneToOne(item.expectedExhausted, wrong)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
