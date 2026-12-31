import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareModelClosedObjectSchemas } from '../src/model-closed-object-delta.js';

interface Label {
  readonly code: 'newly-rejects-extra-keys' | 'ceased-rejecting-extra-keys';
  readonly path: readonly string[];
}

interface CorpusCase {
  readonly id: string;
  readonly before: unknown;
  readonly after: unknown;
  readonly expected: readonly Label[];
  readonly expectedStatus?: 'inconclusive';
}

const corpus = JSON.parse(
  readFileSync(
    resolve(
      import.meta.dirname,
      '../../../fixtures/evaluation/model-object-closure-corpus-v1/corpus.json',
    ),
    'utf8',
  ),
) as { readonly version: number; readonly cases: readonly CorpusCase[] };

function key(caseId: string, label: Label): string {
  return JSON.stringify([caseId, label.code, label.path]);
}

function score(
  actual: readonly { readonly caseId: string; readonly label: Label }[],
  expected: readonly { readonly caseId: string; readonly label: Label }[],
) {
  const remaining = new Map<string, number>();
  for (const item of expected) {
    const labelKey = key(item.caseId, item.label);
    remaining.set(labelKey, (remaining.get(labelKey) ?? 0) + 1);
  }
  let truePositives = 0;
  let falsePositives = 0;
  for (const item of actual) {
    const labelKey = key(item.caseId, item.label);
    const count = remaining.get(labelKey) ?? 0;
    if (count > 0) {
      truePositives++;
      remaining.set(labelKey, count - 1);
    } else {
      falsePositives++;
    }
  }
  const falseNegatives = [...remaining.values()].reduce((sum, count) => sum + count, 0);
  return { truePositives, falsePositives, falseNegatives };
}

describe('model object closure evaluation corpus', () => {
  it('matches all supported labels one to one and keeps unavailable cases separate', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'opposite-sibling-changes',
      'dotted-name-and-nested-path',
      'root-begins-rejecting',
      'reordered-property-declarations',
      'unchanged-pair',
      'unsupported-schema-vocabulary',
      'over-depth-pair',
    ]);

    const actual: { caseId: string; label: Label }[] = [];
    const expected: { caseId: string; label: Label }[] = [];
    const unavailable: string[] = [];
    for (const testCase of corpus.cases) {
      const result = compareModelClosedObjectSchemas(testCase.before, testCase.after);
      expect(result.evidenceLevel, testCase.id).toBe('model_inferred');
      if (testCase.expectedStatus === 'inconclusive') {
        expect(result.status, testCase.id).toBe('inconclusive');
        expect(result.diagnostics).toEqual([
          { code: 'inconclusive', evidenceLevel: 'model_inferred' },
        ]);
        unavailable.push(testCase.id);
        continue;
      }
      expect(result.status, testCase.id).toBe('complete');
      const labels = result.diagnostics.map((diagnostic) => {
        expect(diagnostic).toHaveProperty('path');
        if (!('path' in diagnostic)) throw new Error('complete diagnostic must have a path');
        return { code: diagnostic.code, path: diagnostic.path } as Label;
      });
      actual.push(...labels.map((label) => ({ caseId: testCase.id, label })));
      expected.push(...testCase.expected.map((label) => ({ caseId: testCase.id, label })));
      expect(
        score(
          labels.map((label) => ({ caseId: testCase.id, label })),
          testCase.expected.map((label) => ({ caseId: testCase.id, label })),
        ),
      ).toEqual({
        truePositives: testCase.expected.length,
        falsePositives: 0,
        falseNegatives: 0,
      });
    }

    expect(unavailable).toEqual(['unsupported-schema-vocabulary', 'over-depth-pair']);
    expect(score(actual, expected)).toEqual({
      truePositives: 5,
      falsePositives: 0,
      falseNegatives: 0,
    });
  });

  it('rejects a reversed direction and a dotted path collapsed into nested segments', () => {
    const expected = [
      {
        caseId: 'opposite-sibling-changes',
        label: { code: 'newly-rejects-extra-keys', path: ['request'] },
      },
      {
        caseId: 'opposite-sibling-changes',
        label: { code: 'ceased-rejecting-extra-keys', path: ['response'] },
      },
      {
        caseId: 'dotted-name-and-nested-path',
        label: { code: 'newly-rejects-extra-keys', path: ['metrics.latency'] },
      },
      {
        caseId: 'dotted-name-and-nested-path',
        label: { code: 'newly-rejects-extra-keys', path: ['metrics', 'latency'] },
      },
    ] satisfies readonly { caseId: string; label: Label }[];
    const wrong = [
      expected[0]!,
      {
        ...expected[1]!,
        label: { ...expected[1]!.label, code: 'newly-rejects-extra-keys' as const },
      },
      { ...expected[2]!, label: { ...expected[2]!.label, path: ['metrics', 'latency'] } },
      expected[3]!,
    ];
    expect(score(wrong, expected)).toEqual({
      truePositives: 2,
      falsePositives: 2,
      falseNegatives: 2,
    });
  });
});
