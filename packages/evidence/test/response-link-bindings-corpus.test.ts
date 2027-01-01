import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareOpenApiResponseLinkParameterLoss } from '../src/openapi-response-link-parameter-loss.js';

type Target = { path: string; method: string };
type Label =
  | {
      code: 'removed-required-link-parameter-binding' | 'new-required-link-target-parameter';
      source: Target;
      status: string;
      link: string;
      target: Target;
      parameter: { name: string; in: string };
    }
  | {
      code: 'changed-response-link-target';
      source: Target;
      status: string;
      link: string;
      beforeTarget: Target;
      afterTarget: Target;
    };
type CorpusCase = {
  id: string;
  pr: string;
  before: unknown;
  after: unknown;
  expected: Label[];
};
const corpus = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL(
        '../../../fixtures/evaluation/response-link-bindings-v1/corpus.json',
        import.meta.url,
      ),
    ),
    'utf8',
  ),
) as { version: number; corpusId: string; checkerVersion: string; cases: CorpusCase[] };

type AttributedLabel = { pr: string; caseId: string; label: Label };
const key = (item: AttributedLabel) => JSON.stringify([item.pr, item.caseId, item.label]);
function score(expected: readonly AttributedLabel[], actual: readonly AttributedLabel[]) {
  const remaining = new Map<string, number>();
  for (const item of expected) remaining.set(key(item), (remaining.get(key(item)) ?? 0) + 1);
  let truePositives = 0;
  let falsePositives = 0;
  for (const item of actual) {
    const itemKey = key(item);
    const count = remaining.get(itemKey) ?? 0;
    if (count > 0) {
      truePositives++;
      remaining.set(itemKey, count - 1);
    } else falsePositives++;
  }
  const falseNegatives = [...remaining.values()].reduce((sum, count) => sum + count, 0);
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('OpenAPI response link binding corpus v1', () => {
  it('replays every versioned synthetic PR and matches literal labels with attribution', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.corpusId).toBe('response-link-bindings-v1');
    expect(corpus.checkerVersion).toBe('1.0.0');
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'two-independent-binding-losses',
      'requirement-removed',
      'new-required-parameter',
      'changed-link-target',
      'unchanged-bindings',
    ]);

    const expected: AttributedLabel[] = [];
    const actual: AttributedLabel[] = [];
    for (const testCase of corpus.cases) {
      const result = compareOpenApiResponseLinkParameterLoss(testCase.before, testCase.after);
      expect(result.status, testCase.id).toBe('complete');
      const labels = result.diagnostics.map((diagnostic) => {
        expect(diagnostic).toHaveProperty('evidenceLevel', 'static_tool');
        if (!('evidenceLevel' in diagnostic)) throw new Error('complete diagnostic lacks evidence');
        const { evidenceLevel: _evidenceLevel, ...label } = diagnostic;
        return label as Label;
      });
      expect(labels, testCase.id).toEqual(testCase.expected);
      expected.push(
        ...testCase.expected.map((label) => ({ pr: testCase.pr, caseId: testCase.id, label })),
      );
      actual.push(...labels.map((label) => ({ pr: testCase.pr, caseId: testCase.id, label })));
    }

    expect(score(expected, actual)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(corpus.cases.find(({ id }) => id === 'requirement-removed')?.expected).toEqual([]);
  });

  it('gives no credit when a correct diagnostic is attributed to a different PR', () => {
    const expected = corpus.cases.flatMap((testCase) =>
      testCase.expected.map((label) => ({ pr: testCase.pr, caseId: testCase.id, label })),
    );
    const moved = expected.map((item, index) =>
      index === 0 ? { ...item, pr: 'synthetic-pr-102' } : item,
    );
    expect(score(expected, moved)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.75,
      recall: 0.75,
    });
  });
});
