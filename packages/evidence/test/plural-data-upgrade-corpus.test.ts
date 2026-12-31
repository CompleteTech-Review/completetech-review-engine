import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  assessIcuCldrUpgradeCoverage,
  ICU_CLDR_UPGRADE_COVERAGE_VERSION,
  type IcuCldrUpgradeCoverageInput,
  type IcuCldrUpgradeCoverageResult,
  type IcuCldrUpgradeDiagnostic,
} from '../src/icu-cldr-upgrade-coverage.js';
import type { CldrPluralData } from '../src/icu-plural-selectors.js';

interface Corpus {
  corpusId: string;
  validatorVersion: string;
  previousCldrData: CldrPluralData;
  nextCldrData: CldrPluralData;
  cases: {
    id: string;
    input: Pick<IcuCldrUpgradeCoverageInput, 'targetLocale' | 'target'>;
    expected: Pick<IcuCldrUpgradeCoverageResult, 'status' | 'addedCategories' | 'diagnostics'>;
  }[];
}

type Finding = { caseId: string; diagnostic: IcuCldrUpgradeDiagnostic };

function score(actual: readonly Finding[], expected: readonly Finding[]) {
  const remaining = [...expected];
  for (const finding of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, finding));
    if (index !== -1) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    falseNegatives: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function replay() {
  const url = new URL(
    '../../../fixtures/evaluation/plural-data-upgrade-corpus-v1/corpus.json',
    import.meta.url,
  );
  const corpus = JSON.parse(readFileSync(url, 'utf8')) as Corpus;
  expect(corpus.corpusId).toBe('plural-data-upgrade-corpus-v1');
  expect(corpus.validatorVersion).toBe(ICU_CLDR_UPGRADE_COVERAGE_VERSION);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
    'missing-locale',
    'nested-cardinal-gap',
    'nested-ordinal-gap',
    'partial-coverage',
    'repeated-cardinal',
    'translated-branches',
    'unchanged-sets',
    'unsupported-syntax',
  ]);

  const { previousCldrData, nextCldrData } = corpus;
  const actual: Finding[] = [];
  const expected: Finding[] = [];
  for (const { id, input, expected: label } of corpus.cases) {
    const { diagnostics, ...metadata } = assessIcuCldrUpgradeCoverage({
      ...input,
      previousCldrData,
      nextCldrData,
    });
    expect(metadata, id).toStrictEqual({
      validatorVersion: corpus.validatorVersion,
      evidenceLevel: 'static_tool',
      targetLocale: input.targetLocale,
      previousCldrVersion: previousCldrData.version,
      nextCldrVersion: nextCldrData.version,
      status: label.status,
      addedCategories: label.addedCategories,
    });
    if (label.status === 'inconclusive') {
      expect(diagnostics, id).toStrictEqual(label.diagnostics);
      continue;
    }
    for (const diagnostic of label.diagnostics) {
      expect(diagnostic.code, id).toBe('newly-applicable-category-fallback');
      expected.push({ caseId: id, diagnostic });
    }
    for (const diagnostic of diagnostics) actual.push({ caseId: id, diagnostic });
  }
  return { actual, expected };
}

describe('LocaleGuard plural data upgrade corpus v1', () => {
  it('matches each checked fallback within its case and verifies inconclusive inputs separately', () => {
    const { actual, expected } = replay();
    const result = score(actual, expected);
    console.info('Newly uncovered categories', result);
    expect(result).toEqual({
      truePositives: 6,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a label moved to the covered sibling as one miss and one false positive', () => {
    const { actual, expected } = replay();
    const changed = expected.map(({ caseId, diagnostic }) =>
      caseId === 'nested-ordinal-gap'
        ? {
            caseId,
            diagnostic: { ...diagnostic, path: ['view', 'team', 'tickets', 'other', 'rank'] },
          }
        : { caseId, diagnostic },
    );
    expect(score(actual, changed)).toEqual({
      truePositives: 5,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 5 / 6,
      recall: 5 / 6,
    });
  });

  it('consumes repeated occurrences one at a time', () => {
    const { actual, expected } = replay();
    const repeated = actual.filter(({ caseId }) => caseId === 'repeated-cardinal');
    expect(repeated).toHaveLength(2);
    expect(repeated[0]).toStrictEqual(repeated[1]);
    expect(score([...actual, repeated[0]!], expected)).toMatchObject({
      truePositives: 6,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 6 / 7,
      recall: 1,
    });
    expect(score(actual, [...expected, repeated[0]!])).toMatchObject({
      truePositives: 6,
      falsePositives: 0,
      falseNegatives: 1,
      precision: 1,
      recall: 6 / 7,
    });
  });
});
