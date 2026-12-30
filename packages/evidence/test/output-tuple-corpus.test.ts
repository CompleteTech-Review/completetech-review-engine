import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareModelOutputTupleSchemas } from '../src/model-output-tuple-shape.js';

type PathSegment = { kind: 'property'; name: string } | { kind: 'tuple'; index: number };
type Kind =
  | 'changed-primitive-type'
  | 'removed-tuple-position'
  | 'newly-constrained-trailing-position'
  | 'newly-disallowed-trailing-items';
interface Label {
  caseId: string;
  kind: Kind;
  path: PathSegment[];
}
interface Case {
  id: string;
  before: unknown;
  after: unknown;
  expected: Omit<Label, 'caseId'>[];
  expectedStatus?: 'complete' | 'inconclusive';
}
interface Corpus {
  version: number;
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/output-tuple-corpus-v1/corpus.json', import.meta.url),
);
const requiredCaseIds = [
  'reordered-unlike-primitive-positions',
  'removed-position-in-nested-tuple',
  'newly-constrained-nested-trailing-positions',
  'sibling-tuple-paths-remain-distinct',
  'equivalent-schemas-control',
  'relaxed-trailing-constraints-control',
  'unresolved-reference-inconclusive',
  'ambiguous-dialect-inconclusive',
  'incomplete-tuple-input-inconclusive',
];

function identity(label: Label): string {
  return JSON.stringify([label.caseId, label.kind, label.path]);
}

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => identity(label) === identity(observation));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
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

describe('ModelGuard output tuple shape corpus v1', () => {
  it('scores supported cases one to one by case, diagnostic kind, and full path', () => {
    const expected: Label[] = [];
    const actual: Label[] = [];
    const inconclusive: string[] = [];

    for (const item of loadCorpus().cases) {
      const result = compareModelOutputTupleSchemas(item.before, item.after);
      expect(result.status, item.id).toBe(item.expectedStatus ?? 'complete');
      expect(result.evidenceLevel, item.id).toBe('model_inferred');
      if (result.status === 'inconclusive') {
        expect(result.diagnostics, item.id).toEqual([
          { code: 'inconclusive', evidenceLevel: 'model_inferred' },
        ]);
        expect(item.expected, `${item.id}: inconclusive inputs cannot carry labels`).toEqual([]);
        inconclusive.push(item.id);
        continue;
      }

      const observations: Label[] = result.diagnostics.map((diagnostic) => {
        if (!('path' in diagnostic)) throw new Error('complete result has pathless diagnostic');
        return { caseId: item.id, kind: diagnostic.code, path: [...diagnostic.path] };
      });
      const labels = item.expected.map((label) => ({ caseId: item.id, ...label }));
      expect(score(labels, observations), item.id).toEqual({
        truePositives: labels.length,
        falsePositives: 0,
        misses: 0,
        precision: labels.length ? 1 : null,
        recall: labels.length ? 1 : null,
      });
      expected.push(...labels);
      actual.push(...observations);
    }

    expect(score(expected, actual)).toEqual({
      truePositives: 7,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(inconclusive).toEqual([
      'unresolved-reference-inconclusive',
      'ambiguous-dialect-inconclusive',
      'incomplete-tuple-input-inconclusive',
    ]);
  });

  it('counts a changed full-path label as both an extra and a miss', () => {
    const item = loadCorpus().cases.find(({ id }) => id === 'sibling-tuple-paths-remain-distinct')!;
    const result = compareModelOutputTupleSchemas(item.before, item.after);
    const observations: Label[] = result.diagnostics.map((diagnostic) => {
      if (!('path' in diagnostic)) throw new Error('expected complete tuple diagnostics');
      return { caseId: item.id, kind: diagnostic.code, path: [...diagnostic.path] };
    });
    const expected = item.expected.map((label) => ({ caseId: item.id, ...label }));
    const changedLabel = expected.map((label, index) =>
      index === 0
        ? {
            ...label,
            path: [{ kind: 'property' as const, name: 'wrongSibling' }, ...label.path.slice(1)],
          }
        : label,
    );

    expect(score(changedLabel, observations)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
