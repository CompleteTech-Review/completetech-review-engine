import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareMarkdownReferenceDefinitionScope as compare,
  MARKDOWN_REFERENCE_DEFINITION_SCOPE_VERSION,
  type MarkdownReferenceDefinitionScopeRetarget,
  type MarkdownReferenceDefinitionScopeUse,
} from '../src/markdown-reference-definition-scope.js';

type Input = Parameters<typeof compare>[0];
type Observation = MarkdownReferenceDefinitionScopeRetarget & { caseId: string };
type CorpusCase = {
  id: string;
  input: Input;
  useHistory?: {
    before: MarkdownReferenceDefinitionScopeUse[];
    after: MarkdownReferenceDefinitionScopeUse[];
  };
  expectedComplete: boolean;
  expected: Observation[];
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  checkerVersion: string;
  cases: CorpusCase[];
};

const path = new URL(
  '../../../fixtures/evaluation/assembled-reference-precedence-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as Corpus;

// Empty lists are clean controls. Null means the assembly is unavailable.
const affected: Record<string, string[] | null> = {
  'two-output-swap': ['guide-intro', 'guide-recap'],
  'repeated-fragment': ['tip-first', 'tip-second'],
  'removed-use': ['still-linked'],
  'identical-destinations': [],
  'shadowed-swap': [],
  'foreign-label-only': [],
  'missing-before-order': null,
  'partial-after-order': null,
};

function observe(entry: CorpusCase): Observation[] {
  const result = compare(entry.input);
  expect(result.helperVersion).toBe(corpus.checkerVersion);
  expect(result.evidenceLevel).toBe('static_tool');
  expect(result.complete, entry.id).toBe(entry.expectedComplete);
  return result.retargets.map((item) => ({ caseId: entry.id, ...item }));
}

function score(expected: Observation[], actual: Observation[]) {
  const remaining = [...expected];
  for (const item of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, item));
    if (index >= 0) remaining.splice(index, 1);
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

function caseById(id: string) {
  const entry = corpus.cases.find((item) => item.id === id);
  if (!entry) throw new Error(`Missing corpus case ${id}`);
  return entry;
}

describe('DocSmith assembled reference precedence corpus v1', () => {
  it('pins the checker, complete case inventory and affected occurrences', () => {
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.corpusId).toBe('assembled-reference-precedence-corpus-v1');
    expect(corpus.agentId).toBe('docsmith');
    expect(corpus.checkerVersion).toBe(MARKDOWN_REFERENCE_DEFINITION_SCOPE_VERSION);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(Object.keys(affected).sort());
    for (const entry of corpus.cases) {
      expect(entry.expectedComplete).toBe(affected[entry.id] !== null);
      expect(entry.expected.map(({ use }) => use.occurrenceId).sort()).toEqual(
        affected[entry.id] ?? [],
      );
      for (const label of entry.expected) expect(label.caseId).toBe(entry.id);
    }
  });

  it('matches each retained use and both winning definitions one to one', () => {
    const expected: Observation[] = [];
    const actual: Observation[] = [];
    for (const entry of corpus.cases) {
      const observations = observe(entry);
      if (!entry.expectedComplete) {
        expect(observations, entry.id).toEqual([]);
        continue;
      }
      expect(score(entry.expected, observations), entry.id).toMatchObject({
        truePositives: entry.expected.length,
        falsePositives: 0,
        falseNegatives: 0,
      });
      expected.push(...entry.expected);
      actual.push(...observations);
    }
    expect(score(expected, actual)).toEqual({
      truePositives: 5,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('keeps the same winners when an unrelated output competes for the label', () => {
    const { input } = caseById('two-output-swap');
    const uses = input.fragments.flatMap((fragment) => fragment.uses);
    expect(
      uses
        .filter((use) => use.documentPath === 'out/quick.md')
        .map((use) => use.occurrenceId)
        .sort(),
    ).toEqual(['quick-intro', 'quick-recap']);
    const foreign = caseById('foreign-label-only').input;
    const combined = compare({
      fragments: [...foreign.fragments, ...input.fragments],
      beforeOrder: [...foreign.beforeOrder!, ...input.beforeOrder!],
      afterOrder: [...foreign.afterOrder!, ...input.afterOrder!],
    });
    expect(combined).toStrictEqual(compare(input));
  });

  it('uses only the intersection of the two use inventories for a deletion', () => {
    const { input, useHistory } = caseById('removed-use');
    const { before, after } = useHistory!;
    expect(after.map((use) => use.occurrenceId)).toEqual(['still-linked']);
    const retained = before.filter((use) => after.some((other) => isDeepStrictEqual(use, other)));
    expect(input.fragments.flatMap((fragment) => fragment.uses)).toStrictEqual(retained);
    // Passing the full former inventory would incorrectly credit the deleted use.
    const unfiltered = compare({
      ...input,
      fragments: input.fragments.map((fragment) => ({
        ...fragment,
        uses: before.filter((use) => use.fragmentId === fragment.id),
      })),
    });
    expect(unfiltered.retargets.map(({ use }) => use.occurrenceId)).toEqual([
      'deleted-link',
      'still-linked',
    ]);
  });

  it('charges one miss and one extra for each single-field substitution', () => {
    const entry = caseById('removed-use');
    const actual = observe(entry);
    const label = entry.expected[0]!;
    const { use, beforeDefinition, afterDefinition } = label;
    for (const substitute of [
      { ...label, caseId: 'two-output-swap' },
      { ...label, use: { ...use, label: 'other' } },
      { ...label, use: { ...use, occurrenceId: 'deleted-link' } },
      { ...label, beforeDefinition: { ...beforeDefinition, documentPath: 'out/course.md' } },
      { ...label, beforeDefinition: { ...beforeDefinition, destination: '/wrong.md' } },
      { ...label, afterDefinition: { ...afterDefinition, line: 6 } },
      { ...label, afterDefinition: { ...afterDefinition, destination: '/wrong.md' } },
    ]) {
      expect(score([substitute], actual)).toEqual({
        truePositives: 0,
        falsePositives: 1,
        falseNegatives: 1,
        precision: 0,
        recall: 0,
      });
    }
  });

  it('cannot use a duplicate observation to cover another copy of a fragment', () => {
    const entry = caseById('repeated-fragment');
    const copies = entry.input.fragments.filter((fragment) => fragment.name === 'tip.md');
    expect(copies.map((fragment) => fragment.id).sort()).toEqual(['tip-bottom', 'tip-top']);
    const [first] = observe(entry);
    expect(score(entry.expected, [first!, first!])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
