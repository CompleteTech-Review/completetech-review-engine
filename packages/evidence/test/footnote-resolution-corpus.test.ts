import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareMarkdownFootnoteReferences,
  type MarkdownFootnoteRegressionDiagnostic,
  type MarkdownFootnoteSnapshot,
} from '../src/markdown-footnote-references.js';

interface Case {
  id: string;
  base: MarkdownFootnoteSnapshot;
  head: MarkdownFootnoteSnapshot;
  expected: MarkdownFootnoteRegressionDiagnostic[];
}
interface Corpus {
  version: number;
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/footnote-resolution-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function scoreOneToOne(
  expected: readonly MarkdownFootnoteRegressionDiagnostic[],
  actual: readonly MarkdownFootnoteRegressionDiagnostic[],
) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => stable(label) === stable(diagnostic));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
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
  expect(corpus.version).toBe(1);
  expect(corpus.cases.length).toBeGreaterThan(0);
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

function permute(snapshot: MarkdownFootnoteSnapshot): MarkdownFootnoteSnapshot {
  return {
    ...snapshot,
    uses: [...snapshot.uses].reverse(),
    definitions: [...snapshot.definitions].reverse(),
  };
}

describe('footnote resolution corpus v1', () => {
  it('matches independent labels exactly and preserves attribution under input permutation', () => {
    const corpus = loadCorpus();
    const definiteExpected: MarkdownFootnoteRegressionDiagnostic[] = [];
    const definiteActual: MarkdownFootnoteRegressionDiagnostic[] = [];
    const uncertain: { caseId: string; actual: number; expected: number }[] = [];

    for (const entry of corpus.cases) {
      const input = { base: entry.base, head: entry.head };
      const result = compareMarkdownFootnoteReferences(input).diagnostics;
      expect(scoreOneToOne(entry.expected, result), `${entry.id}: attribution`).toEqual({
        truePositives: entry.expected.length,
        falsePositives: 0,
        falseNegatives: 0,
        precisionDenominator: entry.expected.length,
        recallDenominator: entry.expected.length,
        precision: entry.expected.length ? 1 : null,
        recall: entry.expected.length ? 1 : null,
      });
      const shuffled = compareMarkdownFootnoteReferences({
        base: permute(entry.base),
        head: permute(entry.head),
      }).diagnostics;
      expect(shuffled, `${entry.id}: input permutation`).toEqual(result);

      if (entry.expected.some(({ resolution }) => resolution === 'incomplete-inventory')) {
        expect(
          entry.expected.every(({ resolution }) => resolution === 'incomplete-inventory'),
        ).toBe(true);
        uncertain.push({
          caseId: entry.id,
          actual: result.length,
          expected: entry.expected.length,
        });
        continue;
      }
      definiteExpected.push(...entry.expected);
      definiteActual.push(...result);
    }

    expect(scoreOneToOne(definiteExpected, definiteActual)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 4,
      recallDenominator: 4,
      precision: 1,
      recall: 1,
    });
    expect(uncertain).toEqual([
      {
        caseId: 'incomplete-extraction-kept-out-of-definite-score',
        actual: 2,
        expected: 2,
      },
    ]);
  });

  it('rejects an independently labeled wrong occurrence attribution', () => {
    const entry = loadCorpus().cases.find(
      ({ id }) => id === 'adjacent-document-does-not-resolve-new-use',
    );
    expect(entry).toBeDefined();
    const actual = compareMarkdownFootnoteReferences({
      base: entry!.base,
      head: entry!.head,
    }).diagnostics;
    const wrong = [{ ...entry!.expected[0]!, occurrenceId: 'wrong-occurrence' }];
    expect(scoreOneToOne(wrong, actual)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 0,
      recall: 0,
    });
  });
});
