import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareMarkdownFootnoteCycles,
  MARKDOWN_FOOTNOTE_CYCLES_VERSION,
  type MarkdownFootnoteCycleDiagnostic,
  type MarkdownFootnoteCycleSnapshot,
} from '../src/markdown-footnote-cycles.js';

type CorpusCase = {
  id: string;
  kind: 'seeded' | 'clean';
  base: MarkdownFootnoteCycleSnapshot;
  head: MarkdownFootnoteCycleSnapshot;
  expected: MarkdownFootnoteCycleDiagnostic[];
};

const fixture = new URL(
  '../../../fixtures/evaluation/footnote-recursion-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(fixture, 'utf8')) as {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  checkerVersion: string;
  cases: CorpusCase[];
};

function reverseRecords(snapshot: MarkdownFootnoteCycleSnapshot) {
  return {
    ...snapshot,
    definitions: snapshot.definitions.toReversed(),
    uses: snapshot.uses.toReversed(),
  };
}

type Observation = { caseId: string; diagnostic: MarkdownFootnoteCycleDiagnostic };

function score(expected: readonly Observation[], actual: readonly Observation[]) {
  const unmatched = [...expected];
  for (const observation of actual) {
    const index = unmatched.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index !== -1) unmatched.splice(index, 1);
  }
  const truePositives = expected.length - unmatched.length;
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    falseNegatives: unmatched.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('DocSmith footnote recursion corpus v1', () => {
  it('requires the complete seeded and clean inventories and their label counts', () => {
    expect(corpus).toMatchObject({
      schemaVersion: 1,
      corpusId: 'footnote-recursion-corpus-v1',
      agentId: 'docsmith',
      checkerVersion: MARKDOWN_FOOTNOTE_CYCLES_VERSION,
    });
    const coverage = corpus.cases.map(({ id, kind, base, head, expected }) => {
      expect(base.complete, id).toBe(true);
      expect(head.complete, id).toBe(true);
      return [id, kind, expected.length] as const;
    });
    expect(coverage.sort(([a], [b]) => a.localeCompare(b))).toEqual([
      ['body-reaches-dormant-cycle', 'seeded', 1],
      ['identical-labels-separate-documents', 'clean', 0],
      ['indirect-cycle-under-valid-reference', 'seeded', 1],
      ['pre-existing-cycle-moved', 'clean', 0],
      ['shared-acyclic-tail', 'clean', 0],
      ['two-roots-one-loop', 'seeded', 2],
      ['unused-recursion', 'clean', 0],
    ]);
  });

  it.each(corpus.cases)('replays $id with stable witnesses under record reversal', (entry) => {
    const result = compareMarkdownFootnoteCycles({ base: entry.base, head: entry.head });
    expect(result.validatorVersion).toBe(corpus.checkerVersion);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.diagnostics).toStrictEqual(entry.expected);
    expect(
      compareMarkdownFootnoteCycles({
        base: reverseRecords(entry.base),
        head: reverseRecords(entry.head),
      }),
    ).toStrictEqual(result);
  });

  it('scores case and diagnostic one to one, including ordered witness labels and lines', () => {
    const expected: Observation[] = [];
    const actual: Observation[] = [];
    for (const { id: caseId, base, head, expected: labels } of corpus.cases) {
      expected.push(...labels.map((diagnostic) => ({ caseId, diagnostic })));
      const { diagnostics } = compareMarkdownFootnoteCycles({ base, head });
      actual.push(...diagnostics.map((diagnostic) => ({ caseId, diagnostic })));
    }
    expect(score(expected, actual)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });

    for (const change of [{ label: 'wrong-label' }, { line: 999 }]) {
      const wrong = expected.map(({ caseId, diagnostic }) => {
        if (caseId !== 'indirect-cycle-under-valid-reference') return { caseId, diagnostic };
        const witness = diagnostic.witness.map((step, i) =>
          i === 0 ? { ...step, ...change } : step,
        );
        return { caseId, diagnostic: { ...diagnostic, witness } };
      });
      expect(score(wrong, actual)).toEqual({
        truePositives: 3,
        falsePositives: 1,
        falseNegatives: 1,
        precision: 0.75,
        recall: 0.75,
      });
    }
  });
});
