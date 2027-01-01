import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  checkIcuPluralSelectors,
  type CldrPluralData,
  type IcuPluralDiagnostic,
  type IcuPluralSelectorsInput,
} from '../src/icu-plural-selectors.js';

interface CorpusCase {
  id: string;
  targetLocale: string;
  target: IcuPluralSelectorsInput['target'];
  expected: IcuPluralDiagnostic[];
}

interface Corpus {
  version: string;
  categoryTable: CldrPluralData;
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/icu-selector-corpus-v1/corpus.json', import.meta.url),
);
const requiredCaseIds = [
  'cardinal-category-rejected',
  'ordinal-categories-accepted',
  'nested-ordinal-kind-and-location',
  'exact-numeric-branch-accepted',
  'corrected-translation',
  'unavailable-target-locale',
  'unavailable-message-syntax',
  'unsupported-message-syntax',
];

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function score(actual: readonly IcuPluralDiagnostic[], labels: readonly IcuPluralDiagnostic[]) {
  const remaining = [...labels];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(diagnostic));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision:
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : null,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe('icu-selector-corpus-v1');
  expect(corpus.categoryTable.version).toBeTruthy();
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredCaseIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

const supportedFinding = (diagnostic: IcuPluralDiagnostic) =>
  diagnostic.code === 'unsupported-plural-category' ||
  diagnostic.code === 'duplicate-selector' ||
  diagnostic.code === 'missing-other-branch';
const unavailableFinding = (diagnostic: IcuPluralDiagnostic) =>
  diagnostic.code === 'missing-locale-data' || diagnostic.code === 'syntax-unavailable';
const unsupportedFinding = (diagnostic: IcuPluralDiagnostic) =>
  diagnostic.code === 'unsupported-syntax';

describe('LocaleGuard ICU selector corpus v1', () => {
  it('matches independently authored labels one to one and reports separated metrics', () => {
    const corpus = loadCorpus();
    const outputs = corpus.cases.map((item) => ({
      item,
      result: checkIcuPluralSelectors({
        targetLocale: item.targetLocale,
        target: item.target,
        cldrData: corpus.categoryTable,
      }),
    }));

    for (const { item, result: checkResult } of outputs) {
      const shouldBeInconclusive = item.expected.some(
        (diagnostic) =>
          diagnostic.code === 'missing-locale-data' ||
          diagnostic.code === 'syntax-unavailable' ||
          diagnostic.code === 'unsupported-syntax',
      );
      expect(checkResult.status, `${item.id}: result status`).toBe(
        shouldBeInconclusive ? 'inconclusive' : 'checked',
      );
      const metrics = score(checkResult.diagnostics, item.expected);
      expect(metrics.falsePositives, `${item.id}: unexpected diagnostics`).toBe(0);
      expect(metrics.misses, `${item.id}: missing diagnostics`).toBe(0);
    }

    const allActual = outputs.flatMap(({ result }) => result.diagnostics);
    const allLabels = corpus.cases.flatMap(({ expected }) => expected);
    const selectorMetrics = score(
      allActual.filter(supportedFinding),
      allLabels.filter(supportedFinding),
    );
    console.info(`selector findings: ${JSON.stringify(selectorMetrics)}`);
    expect(selectorMetrics.truePositives).toBeGreaterThan(0);
    expect(selectorMetrics.precision).toBe(1);
    expect(selectorMetrics.recall).toBe(1);

    const unavailableCases = corpus.cases.filter((item) => item.expected.some(unavailableFinding));
    const unsupportedCases = corpus.cases.filter((item) => item.expected.some(unsupportedFinding));
    const unavailableMetrics = score(
      allActual.filter(unavailableFinding),
      allLabels.filter(unavailableFinding),
    );
    const unsupportedMetrics = score(
      allActual.filter(unsupportedFinding),
      allLabels.filter(unsupportedFinding),
    );
    console.info(
      `unavailable cases: ${unavailableCases.length}; unavailable diagnostics: ${JSON.stringify(unavailableMetrics)}`,
    );
    console.info(
      `unsupported cases: ${unsupportedCases.length}; unsupported diagnostics: ${JSON.stringify(unsupportedMetrics)}`,
    );
    expect(unavailableCases.map(({ id }) => id)).toEqual([
      'unavailable-target-locale',
      'unavailable-message-syntax',
    ]);
    expect(unsupportedCases.map(({ id }) => id)).toEqual(['unsupported-message-syntax']);
    expect(unavailableMetrics.falsePositives).toBe(0);
    expect(unavailableMetrics.misses).toBe(0);
    expect(unsupportedMetrics.falsePositives).toBe(0);
    expect(unsupportedMetrics.misses).toBe(0);
  });

  it('rejects a wrong independent label and never reuses a label', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(({ id }) => id === 'cardinal-category-rejected')!;
    const actual = checkIcuPluralSelectors({
      targetLocale: item.targetLocale,
      target: item.target,
      cldrData: corpus.categoryTable,
    }).diagnostics;
    const wrongLabel = [{ ...item.expected[0]!, argument: 'wrongArgument' }];

    expect(score(actual, wrongLabel)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
    expect(score([...actual, ...actual], item.expected)).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      misses: 0,
    });
  });
});
