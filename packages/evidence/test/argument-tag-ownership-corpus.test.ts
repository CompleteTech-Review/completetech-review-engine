import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareIcuRichTextArgumentScope,
  ICU_RICH_TEXT_ARGUMENT_SCOPE_VERSION,
  type IcuRichTextArgumentScopeDiagnostic,
  type IcuRichTextArgumentScopeInput,
} from '../src/icu-rich-text-argument-scope.js';

type CorpusCase = {
  id: string;
  description: string;
  input: IcuRichTextArgumentScopeInput;
  expected: IcuRichTextArgumentScopeDiagnostic[];
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  checkerVersion: string;
  scope: string;
  cases: CorpusCase[];
};
type LabeledWitness = { caseId: string; diagnostic: IcuRichTextArgumentScopeDiagnostic };

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/argument-tag-ownership-v1/corpus.json', import.meta.url),
);
const REQUIRED_CASE_IDS = [
  'text-only-translation',
  'stable-nested-markup',
  'name-escapes-link',
  'swapped-sibling-arguments',
  'one-selector-branch-moves-argument',
] as const;

function witnessKey(witness: LabeledWitness): string {
  return JSON.stringify([witness.caseId, witness.diagnostic]);
}

function score(expected: readonly LabeledWitness[], actual: readonly LabeledWitness[]) {
  const remaining = expected.map(witnessKey);
  let truePositives = 0;
  for (const witness of actual) {
    const index = remaining.indexOf(witnessKey(witness));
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
  expect(corpus.corpusId).toBe('argument-tag-ownership-v1');
  expect(corpus.agentId).toBe('evidence');
  expect(corpus.checkerVersion).toBe(ICU_RICH_TEXT_ARGUMENT_SCOPE_VERSION);
  const ids = corpus.cases.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  return corpus;
}

describe('ICU rich text argument tag ownership corpus v1', () => {
  it('replays exact independent records and scores each case-scoped witness', () => {
    const corpus = loadCorpus();
    const expected: LabeledWitness[] = [];
    const actual: LabeledWitness[] = [];

    for (const entry of corpus.cases) {
      const result = compareIcuRichTextArgumentScope(entry.input);
      expect(result.validatorVersion, entry.id).toBe(ICU_RICH_TEXT_ARGUMENT_SCOPE_VERSION);
      expect(result.evidenceLevel, entry.id).toBe('static_tool');
      expect(result.status, entry.id).toBe('checked');
      expect(result.diagnostics, entry.id).toEqual(entry.expected);
      expected.push(...entry.expected.map((diagnostic) => ({ caseId: entry.id, diagnostic })));
      actual.push(...result.diagnostics.map((diagnostic) => ({ caseId: entry.id, diagnostic })));
    }

    expect(score(expected, actual)).toEqual({
      truePositives: 8,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 8,
      recallDenominator: 8,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a changed witness as one miss and one extra', () => {
    const corpus = loadCorpus();
    const expected: LabeledWitness[] = corpus.cases.flatMap((entry) =>
      entry.expected.map((diagnostic) => ({ caseId: entry.id, diagnostic })),
    );
    const actual: LabeledWitness[] = corpus.cases.flatMap((entry) => {
      const result = compareIcuRichTextArgumentScope(entry.input);
      return result.diagnostics.map((diagnostic) => ({ caseId: entry.id, diagnostic }));
    });
    const altered = expected.map((witness, index) =>
      index === 0
        ? {
            caseId: witness.caseId,
            diagnostic: { ...witness.diagnostic, tagPath: ['incorrect-owner'] },
          }
        : witness,
    );

    expect(score(altered, actual)).toEqual({
      truePositives: 7,
      falsePositives: 1,
      falseNegatives: 1,
      precisionDenominator: 8,
      recallDenominator: 8,
      precision: 7 / 8,
      recall: 7 / 8,
    });
    expect(score(expected, [...actual, actual[0]!])).toMatchObject({
      truePositives: 8,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 8 / 9,
      recall: 1,
    });
  });
});
