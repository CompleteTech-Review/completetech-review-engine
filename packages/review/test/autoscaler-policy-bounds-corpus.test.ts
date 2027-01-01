import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assessHpaScalingBehavior } from '../src/hpa-scaling-behavior.js';

interface Label {
  file: string;
  code: string;
  direction?: 'scaleUp' | 'scaleDown';
  policyIndex?: number;
}

interface CorpusCase {
  id: string;
  headSha: string;
  changes: { file: string; line?: number; manifest: unknown }[];
  expected: Label[];
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/autoscaler-policy-bounds-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { id: string; revision: string; cases: CorpusCase[] };

const identity = (label: Label): string =>
  JSON.stringify([label.file, label.code, label.direction ?? null, label.policyIndex ?? null]);

function score(expected: Label[], actual: Label[]) {
  const remaining = new Map<string, number>();
  for (const label of expected) {
    const key = identity(label);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  let truePositives = 0;
  let falsePositives = 0;
  for (const label of actual) {
    const key = identity(label);
    const count = remaining.get(key) ?? 0;
    if (count) {
      truePositives += 1;
      remaining.set(key, count - 1);
    } else {
      falsePositives += 1;
    }
  }
  const falseNegatives = [...remaining.values()].reduce((sum, count) => sum + count, 0);
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: truePositives / (truePositives + falsePositives) || 0,
    recall: truePositives / (truePositives + falseNegatives) || 0,
  };
}

function observe(testCase: CorpusCase): Label[] {
  const result = assessHpaScalingBehavior({ headSha: testCase.headSha, changes: testCase.changes });
  for (const observation of result.observations) {
    expect(observation.headSha).toBe(testCase.headSha);
    expect(observation.evidenceLevel).toBe('model_inferred');
  }
  return result.observations.map(({ file, code, direction, policyIndex }) => ({
    file,
    code,
    ...(direction === undefined ? {} : { direction }),
    ...(policyIndex === undefined ? {} : { policyIndex }),
  }));
}

describe('autoscaler policy bounds evaluation corpus', () => {
  it('scores the versioned fictional cases with one-to-one file/direction/policy labels', () => {
    expect(corpus.id).toBe('autoscaler-policy-bounds');
    expect(corpus.revision).toBe('v1');
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'paired-broken-revision',
      'scale-up-corrected-scale-down-still-broken',
      'both-directions-corrected-boundaries',
      'disabled-directions-and-omitted-fields',
    ]);

    const totals = corpus.cases.reduce(
      (sum, testCase) => {
        const result = score(testCase.expected, observe(testCase));
        sum.truePositives += result.truePositives;
        sum.falsePositives += result.falsePositives;
        sum.falseNegatives += result.falseNegatives;
        return sum;
      },
      { truePositives: 0, falsePositives: 0, falseNegatives: 0 },
    );

    expect(totals).toEqual({ truePositives: 3, falsePositives: 0, falseNegatives: 0 });
    expect(totals.truePositives / (totals.truePositives + totals.falsePositives)).toBe(1);
    expect(totals.truePositives / (totals.truePositives + totals.falseNegatives)).toBe(1);
  });

  it('counts a wrong label as a false positive and false negative', () => {
    const testCase = corpus.cases[0]!;
    const actual = observe(testCase);
    const wrong = actual.map((label, index) =>
      index === 0 ? { ...label, code: 'invalid-select-policy' } : label,
    );
    expect(score(testCase.expected, wrong)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('counts a duplicate observation as a false positive', () => {
    const testCase = corpus.cases[0]!;
    const actual = observe(testCase);
    expect(score(testCase.expected, [...actual, actual[0]!])).toEqual({
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 2 / 3,
      recall: 1,
    });
  });
});
