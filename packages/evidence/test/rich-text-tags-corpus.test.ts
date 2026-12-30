import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareIcuRichTextParity,
  ICU_RICH_TEXT_PARITY_VERSION,
  type IcuRichTextDiagnostic,
  type IcuRichTextParityInput,
} from '../src/icu-rich-text-parity.js';

type CorpusCase = {
  id: string;
  description: string;
  input: IcuRichTextParityInput;
  expected: IcuRichTextDiagnostic[];
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  checkerVersion: string;
  scope: string;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/rich-text-tags-corpus-v1/corpus.json', import.meta.url),
);
const REQUIRED_CASE_IDS = [
  'clean-translated',
  'branch-local-omission',
  'missing-repeated-occurrence',
  'extra-occurrence',
  'nested-location',
  'message-scoped-identifiers',
  'incomplete-required-message-set',
] as const;

function identity(diagnostic: IcuRichTextDiagnostic): string {
  return JSON.stringify(diagnostic);
}

function score(
  expected: readonly IcuRichTextDiagnostic[],
  actual: readonly IcuRichTextDiagnostic[],
) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.indexOf(identity(diagnostic));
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

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('rich-text-tags-corpus-v1');
  expect(corpus.agentId).toBe('evidence');
  expect(corpus.checkerVersion).toBe(ICU_RICH_TEXT_PARITY_VERSION);
  expect(corpus.scope).toMatch(/already parsed/i);
  const ids = corpus.cases.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  return corpus;
}

describe('rich text tags evaluation corpus v1', () => {
  it('replays exact independently labeled diagnostics with attribution and separates unknowns', () => {
    const corpus = loadCorpus();
    const expectedScored: IcuRichTextDiagnostic[] = [];
    const actualScored: IcuRichTextDiagnostic[] = [];
    const expectedUnknown: IcuRichTextDiagnostic[] = [];
    const actualUnknown: IcuRichTextDiagnostic[] = [];

    for (const entry of corpus.cases) {
      const result = compareIcuRichTextParity(entry.input);
      expect(result.validatorVersion).toBe(ICU_RICH_TEXT_PARITY_VERSION);
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.diagnostics, entry.id).toEqual(entry.expected);
      const known = entry.expected.filter(({ code }) => code !== 'unknown-message');
      const actualKnown = result.diagnostics.filter(({ code }) => code !== 'unknown-message');
      const unknown = entry.expected.filter(({ code }) => code === 'unknown-message');
      const actualUnknownCase = result.diagnostics.filter(({ code }) => code === 'unknown-message');
      expectedScored.push(...known);
      actualScored.push(...actualKnown);
      expectedUnknown.push(...unknown);
      actualUnknown.push(...actualUnknownCase);
    }

    expect(score(expectedScored, actualScored)).toEqual({
      truePositives: 7,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 7,
      recallDenominator: 7,
      precision: 1,
      recall: 1,
    });
    expect(score(expectedUnknown, actualUnknown)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 1,
      recall: 1,
    });
  });

  it('fails the score when a positive is missed or a spurious diagnostic is added', () => {
    const expected = loadCorpus().cases.flatMap(({ expected }) =>
      expected.filter(({ code }) => code !== 'unknown-message'),
    );
    const omitted = score(expected, expected.slice(1));
    expect(omitted).toMatchObject({ falseNegatives: 1, precision: 1, recall: 6 / 7 });
    const spurious = score(expected, [...expected, { code: 'extra-tag', messageId: 'invented' }]);
    expect(spurious).toMatchObject({ falsePositives: 1, precision: 7 / 8, recall: 1 });
    const both = score(expected, [
      ...expected.slice(1),
      { code: 'extra-tag', messageId: 'invented' },
    ]);
    expect(both).toMatchObject({
      falsePositives: 1,
      falseNegatives: 1,
      precision: 6 / 7,
      recall: 6 / 7,
    });
  });
});
