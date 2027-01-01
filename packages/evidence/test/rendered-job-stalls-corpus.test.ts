import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  checkHelmJobCompletionTargets,
  type HelmJobCompletionObservation,
  type HelmJobCompletionTargetsInput,
} from '../src/helm-job-completion-targets.js';

type Label = HelmJobCompletionObservation & { caseId: string };
type Corpus = {
  cases: {
    id: string;
    input: HelmJobCompletionTargetsInput;
    expected: { observations: HelmJobCompletionObservation[]; findingIds: string[] };
  }[];
  expectedLabels: Label[];
};
const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/rendered-job-stalls-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as Corpus;
const stable = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
};
function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = [...actual];
  let truePositives = 0;
  for (const label of expected) {
    const index = remaining.findIndex((observation) => stable(observation) === stable(label));
    if (index !== -1) {
      truePositives += 1;
      remaining.splice(index, 1);
    }
  }
  const falsePositives = remaining.length;
  const misses = expected.length - truePositives;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: truePositives / (truePositives + falsePositives),
    recall: truePositives / (truePositives + misses),
  };
}

describe('rendered Job stalls evaluation corpus', () => {
  it('replays case observations and matches confirmed stalls one to one by case', () => {
    const actual: Label[] = [];
    for (const item of corpus.cases) {
      const result = checkHelmJobCompletionTargets(item.input);
      if (item.input.completeness === 'complete') {
        expect(result.status, item.id).toBe('complete');
        expect(result.observations, item.id).toEqual(item.expected.observations);
      } else {
        expect(result.status, item.id).toBe('inconclusive');
        expect(result.observations, item.id).toEqual([]);
      }
      expect(
        result.findings.map((finding) => `${item.id}/${finding.namespace}-${finding.job}`),
        item.id,
      ).toEqual(item.expected.findingIds);
      actual.push(...result.findings.map((finding) => ({ caseId: item.id, ...finding })));
    }

    expect(score(corpus.expectedLabels, actual)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('fails the score when an expected label is perturbed', () => {
    const actual = corpus.cases.flatMap((item) =>
      checkHelmJobCompletionTargets(item.input).findings.map((finding) => ({
        caseId: item.id,
        ...finding,
      })),
    );
    const perturbed = corpus.expectedLabels.map((label, index) =>
      index === 0 ? { ...label, documentIndex: label.documentIndex + 1 } : label,
    );
    expect(score(perturbed, actual)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 1,
      precision: 0.75,
      recall: 0.75,
    });
  });
});
