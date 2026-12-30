import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareIcuExactSelectors,
  type IcuExactSelectorDiagnostic,
  type IcuExactSelectorParityInput,
} from '../src/icu-exact-selector-parity.js';

interface CorpusCase extends IcuExactSelectorParityInput {
  id: string;
  expected: IcuExactSelectorDiagnostic[];
  unavailable?: string;
}

interface Corpus {
  schemaVersion: number;
  corpusId: string;
  targetLocale: string;
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/icu-exact-number-corpus-v1/corpus.json', import.meta.url),
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
const expectedCaseIds = [
  'cardinal-exact-selector-disappears-category-stays',
  'ordinal-decimal-exact-selector-disappears',
  'same-argument-independent-outer-branches',
  'reordered-selectors-are-clean',
  'corrected-translation-restores-exact-selector',
  'added-target-exact-selector-is-allowed',
  'missing-message-is-unavailable-case',
];

function sameDiagnostic(a: IcuExactSelectorDiagnostic, b: IcuExactSelectorDiagnostic): boolean {
  return JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
}

function score(
  actual: readonly IcuExactSelectorDiagnostic[],
  expected: readonly IcuExactSelectorDiagnostic[],
) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => sameDiagnostic(label, observation));
    if (index >= 0) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const falsePositives = actual.length - truePositives;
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

describe('ICU exact numeric selector corpus v1', () => {
  it('replays every explicitly listed parsed fixture against independent labels', () => {
    expect(corpus).toMatchObject({ schemaVersion: 1, corpusId: 'icu-exact-number-corpus-v1' });
    expect(corpus.cases.map(({ id }) => id)).toEqual(expectedCaseIds);
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const availableActual: IcuExactSelectorDiagnostic[] = [];
    const availableExpected: IcuExactSelectorDiagnostic[] = [];
    let unavailableCases = 0;
    for (const item of corpus.cases) {
      const actual = compareIcuExactSelectors({
        targetLocale: corpus.targetLocale,
        source: item.source,
        target: item.target,
      }).diagnostics;
      const matched = score(actual, item.expected);
      if (item.unavailable) {
        unavailableCases++;
        expect(item.expected, item.id).toHaveLength(1);
        expect(item.expected[0]?.code, item.id).toBe('missing-target-message');
        continue;
      }
      expect(matched, item.id).toEqual({
        truePositives: item.expected.length,
        falsePositives: 0,
        falseNegatives: 0,
        precision: item.expected.length ? 1 : null,
        recall: item.expected.length ? 1 : null,
      });
      availableActual.push(...actual);
      availableExpected.push(...item.expected);
    }
    const measured = score(availableActual, availableExpected);
    console.info(
      `available cases=${corpus.cases.length - unavailableCases}; unavailable cases=${unavailableCases}; ` +
        `precision=${measured.precision}; recall=${measured.recall}`,
    );
    expect(measured.precision).toBe(1);
    expect(measured.recall).toBe(1);
    expect(unavailableCases).toBe(1);
  });

  it('treats an intentionally incorrect label as both a false positive and a miss', () => {
    const item = corpus.cases.find(
      ({ id }) => id === 'cardinal-exact-selector-disappears-category-stays',
    );
    expect(item).toBeDefined();
    const actual = compareIcuExactSelectors({
      targetLocale: corpus.targetLocale,
      source: item!.source,
      target: item!.target,
    }).diagnostics;
    const incorrect = [{ ...item!.expected[0]!, selector: '=9' }];
    expect(score(actual, incorrect)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
  });
});
