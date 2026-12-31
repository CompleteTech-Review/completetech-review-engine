import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareModelArrayUniqueness } from '../src/model-array-uniqueness.js';

interface Label {
  readonly property: string;
  readonly beforeState: 'omitted' | 'explicit-false';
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
      '../../../fixtures/evaluation/array-uniqueness-corpus-v1/corpus.json',
    ),
    'utf8',
  ),
) as { readonly version: number; readonly cases: readonly CorpusCase[] };

function key(caseId: string, label: Label): string {
  return JSON.stringify([caseId, label.property, label.beforeState]);
}

function score(
  actual: readonly { caseId: string; label: Label }[],
  expected: readonly { caseId: string; label: Label }[],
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

describe('ModelGuard array uniqueness evaluation corpus', () => {
  it('replays seeded edits against independent property and prior-state labels', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'seeded-cardinality-boundaries',
      'opposite-constraint-directions',
      'explicit-relaxation',
      'unsupported-tuple',
    ]);

    const actual: { caseId: string; label: Label }[] = [];
    const expected: { caseId: string; label: Label }[] = [];
    const incomplete: string[] = [];
    for (const testCase of corpus.cases) {
      const result = compareModelArrayUniqueness(testCase.before, testCase.after);
      expect(result.evidenceLevel, testCase.id).toBe('model_inferred');
      if (testCase.expectedStatus === 'inconclusive') {
        expect(result.status, testCase.id).toBe('inconclusive');
        expect(result.diagnostics).toEqual([
          { code: 'inconclusive', evidenceLevel: 'model_inferred' },
        ]);
        incomplete.push(testCase.id);
        continue;
      }

      expect(result.status, testCase.id).toBe('complete');
      const labels = result.diagnostics.map((diagnostic) => {
        expect(diagnostic).toHaveProperty('property');
        if (!('property' in diagnostic))
          throw new Error('complete diagnostic must have a property');
        return {
          property: diagnostic.property,
          beforeState: diagnostic.beforeUniqueItems === undefined ? 'omitted' : 'explicit-false',
        } satisfies Label;
      });
      actual.push(...labels.map((label) => ({ caseId: testCase.id, label })));
      expected.push(...testCase.expected.map((label) => ({ caseId: testCase.id, label })));
      expect(
        score(
          labels.map((label) => ({ caseId: testCase.id, label })),
          testCase.expected.map((label) => ({ caseId: testCase.id, label })),
        ),
      ).toEqual({ truePositives: testCase.expected.length, falsePositives: 0, falseNegatives: 0 });
    }

    expect(incomplete).toEqual(['unsupported-tuple']);
    const counts = score(actual, expected);
    expect(counts).toEqual({ truePositives: 4, falsePositives: 0, falseNegatives: 0 });
    expect(counts.truePositives / (counts.truePositives + counts.falsePositives)).toBe(1);
    expect(counts.truePositives / (counts.truePositives + counts.falseNegatives)).toBe(1);
  });

  it('counts a changed expected property as one extra and one miss', () => {
    const testCase = corpus.cases[0]!;
    const result = compareModelArrayUniqueness(testCase.before, testCase.after);
    const actual = result.diagnostics.flatMap((diagnostic) =>
      'property' in diagnostic
        ? [
            {
              caseId: testCase.id,
              label: {
                property: diagnostic.property,
                beforeState:
                  diagnostic.beforeUniqueItems === undefined
                    ? ('omitted' as const)
                    : ('explicit-false' as const),
              },
            },
          ]
        : [],
    );
    const expected = testCase.expected.map((label, index) => ({
      caseId: testCase.id,
      label: index === 0 ? { ...label, property: 'wrong-property' } : label,
    }));
    expect(score(actual, expected)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 1,
    });
  });
});
