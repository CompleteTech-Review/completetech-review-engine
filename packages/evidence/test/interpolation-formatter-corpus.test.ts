import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareI18nextFormatterParity,
  I18NEXT_FORMATTER_PARITY_VERSION,
  type I18nextFormatterParityDiagnostic,
} from '../src/i18next-formatter-parity.js';

type CorpusCase = {
  id: string;
  description: string;
  input: Parameters<typeof compareI18nextFormatterParity>[0];
  expected: {
    diagnostics: I18nextFormatterParityDiagnostic[];
    status?: 'inconclusive';
  };
};

type Corpus = {
  schemaVersion: number;
  corpusId: string;
  checkerVersion: string;
  scope: string;
  cases: CorpusCase[];
};

type Label = { caseId: string; diagnostic: I18nextFormatterParityDiagnostic };
type Score = {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precision: number | null;
  recall: number | null;
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/interpolation-formatter-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

function scoreOneToOne(expected: readonly Label[], actual: readonly Label[]): Score {
  const remaining = expected.map((label) => JSON.stringify(label));
  let truePositives = 0;
  for (const label of actual) {
    const index = remaining.indexOf(JSON.stringify(label));
    if (index < 0) continue;
    truePositives += 1;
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
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('interpolation-formatter-corpus-v1');
  expect(corpus.checkerVersion).toBe(I18NEXT_FORMATTER_PARITY_VERSION);
  expect(corpus.scope).toMatch(/offline.*synthetic/i);
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('interpolation formatter corpus v1', () => {
  it('replays exact diagnostic labels and scores precision and recall one to one', () => {
    const corpus = loadCorpus();
    const expectedLabels: Label[] = [];
    const actualLabels: Label[] = [];
    const caseIds = new Set<string>();

    for (const entry of corpus.cases) {
      caseIds.add(entry.id);
      const result = compareI18nextFormatterParity(entry.input);
      expect(result.validatorVersion, entry.id).toBe(I18NEXT_FORMATTER_PARITY_VERSION);
      expect(result.diagnostics, entry.id).toEqual(entry.expected.diagnostics);
      expect(result.status, entry.id).toBe(entry.expected.status ?? 'checked');

      expectedLabels.push(
        ...entry.expected.diagnostics.map((diagnostic) => ({ caseId: entry.id, diagnostic })),
      );
      actualLabels.push(
        ...result.diagnostics.map((diagnostic) => ({ caseId: entry.id, diagnostic })),
      );
      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain('PRIVATE_SOURCE_TEXT');
      expect(serialized).not.toContain('PRIVATE_TRANSLATION_TEXT');
    }

    const score = scoreOneToOne(expectedLabels, actualLabels);
    console.info('interpolation-formatter-corpus-v1 scores', score, {
      cases: caseIds.size,
      labels: expectedLabels.length,
    });
    expect(score).toEqual({
      truePositives: expectedLabels.length,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('rejects a deliberately wrong label as both a false positive and a false negative', () => {
    const wrongLabel: Label = {
      caseId: 'negative-control',
      diagnostic: {
        code: 'added-formatter',
        path: ['negative-control'],
        variable: 'amount',
        escaping: 'escaped',
        formatter: 'date',
      },
    };
    const expected: Label[] = [
      {
        ...wrongLabel,
        diagnostic: { ...wrongLabel.diagnostic, code: 'missing-formatter' },
      },
    ];
    expect(scoreOneToOne(expected, [wrongLabel])).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
  });
});
