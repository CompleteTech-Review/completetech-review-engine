import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareMarkdownFootnoteReferences,
  type MarkdownFootnoteSnapshot,
  type MarkdownFootnoteRegressionDiagnostic,
} from '../src/markdown-footnote-references.js';

type Diagnostic = MarkdownFootnoteRegressionDiagnostic;
interface CorpusCase {
  id: string;
  base: MarkdownFootnoteSnapshot;
  head: MarkdownFootnoteSnapshot;
  expected: Diagnostic[];
  unavailable: Diagnostic[];
}
interface Corpus {
  version: number;
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/footnote-document-scope-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredCaseIds = [
  'paragraph-moves-between-documents',
  'corrected-target-definition',
  'incomplete-extraction-remains-uncertain',
];

function sameDiagnostic(left: Diagnostic, right: Diagnostic): boolean {
  return (
    left.code === right.code &&
    left.resolution === right.resolution &&
    left.occurrenceId === right.occurrenceId &&
    left.documentPath === right.documentPath &&
    left.line === right.line
  );
}

function score(expected: readonly Diagnostic[], actual: readonly Diagnostic[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => sameDiagnostic(label, observation));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredCaseIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('Markdown footnote document scope corpus v1', () => {
  it('matches full diagnostic identities and preserves unavailable extraction separately', () => {
    const corpus = loadCorpus();
    const expected: Diagnostic[] = [];
    const actual: Diagnostic[] = [];
    const unavailable: Diagnostic[] = [];

    for (const item of corpus.cases) {
      const observations = compareMarkdownFootnoteReferences(item).diagnostics;
      const supported = score(
        item.expected,
        observations.filter((diagnostic) => diagnostic.resolution !== 'incomplete-inventory'),
      );
      expect(supported.falsePositives, `${item.id}: unexpected diagnostics`).toBe(0);
      expect(supported.misses, `${item.id}: missing diagnostics`).toBe(0);
      expected.push(...item.expected);
      actual.push(
        ...observations.filter((diagnostic) => diagnostic.resolution !== 'incomplete-inventory'),
      );
      unavailable.push(...item.unavailable);
      for (const label of item.unavailable) {
        expect(observations.some((diagnostic) => sameDiagnostic(label, diagnostic))).toBe(true);
      }
    }

    const measured = score(expected, actual);
    console.info('supported footnote regressions', measured);
    console.info('uncertain incomplete-inventory outcomes', unavailable.length);
    expect(measured).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailable).toHaveLength(1);

    const moved = actual.find(({ occurrenceId }) => occurrenceId === 'moved-paragraph-use');
    expect(moved).toEqual({
      code: 'retained-reference-unresolved',
      resolution: 'missing-definition',
      occurrenceId: 'moved-paragraph-use',
      documentPath: 'docs/target.md',
      line: 11,
    });
    const serialized = JSON.stringify(compareMarkdownFootnoteReferences(corpus.cases[0]!));
    for (const privateText of [
      'source-note',
      'local-note',
      'The paragraph prose',
      'deleted-note',
    ]) {
      expect(serialized).not.toContain(privateText);
    }
    expect(serialized).not.toContain('deleted-use');
  });

  it('counts a deliberately wrong occurrence label as both a miss and an extra', () => {
    const item = loadCorpus().cases.find(({ id }) => id === 'paragraph-moves-between-documents')!;
    const actual = compareMarkdownFootnoteReferences(item).diagnostics;
    const wrong = item.expected.map((diagnostic, index) =>
      index === 0 ? { ...diagnostic, occurrenceId: 'wrong-occurrence' } : diagnostic,
    );
    expect(score(wrong, actual)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });
  });
});
