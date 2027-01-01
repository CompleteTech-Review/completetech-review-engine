import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareI18nextInterpolationCounts,
  type I18nextInterpolationCountsDiagnostic,
  type I18nextInterpolationMessage,
} from '../src/i18next-interpolation-counts.js';

type Observation = {
  kind: 'count-changed';
  namespace: string;
  message: string;
  branch: string;
  variable: string;
  sourceCount: number;
  targetCount: number;
};
type CorpusCase = {
  id: string;
  description: string;
  source: I18nextInterpolationMessage[];
  target: I18nextInterpolationMessage[];
  sourceComplete: boolean;
  targetComplete: boolean;
  labels: { observations: Observation[]; indeterminate: boolean };
};
const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/interpolation-branch-counts-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function observe(example: CorpusCase): {
  observations: Observation[];
  indeterminate: boolean;
  serialized: string;
} {
  const result = compareI18nextInterpolationCounts({
    file: 'synthetic-locales.json',
    source: example.source,
    target: example.target,
    sourceComplete: example.sourceComplete,
    targetComplete: example.targetComplete,
  });
  const observations = result.diagnostics.flatMap((item: I18nextInterpolationCountsDiagnostic) =>
    item.code === 'count-changed'
      ? [
          {
            kind: 'count-changed' as const,
            namespace: item.namespace,
            message: item.message,
            branch: item.branch,
            variable: item.variable!,
            sourceCount: item.sourceCount!,
            targetCount: item.targetCount!,
          },
        ]
      : [],
  );
  return {
    observations,
    indeterminate: result.status === 'inconclusive',
    serialized: JSON.stringify(result),
  };
}

function oneToOneMatch(expected: readonly Observation[], actual: readonly Observation[]): boolean {
  if (expected.length !== actual.length) return false;
  const remaining = new Map<string, number>();
  for (const item of expected) {
    const key = JSON.stringify(item);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  for (const item of actual) {
    const key = JSON.stringify(item);
    const count = remaining.get(key) ?? 0;
    if (!count) return false;
    if (count === 1) remaining.delete(key);
    else remaining.set(key, count - 1);
  }
  return remaining.size === 0;
}

const expectedCaseIds = [
  'redistributed-between-explicit-branches',
  'redistributed-within-one-branch',
  'same-message-key-isolated-by-namespace',
  'reordered-text-is-clean',
  'empty-messages-are-clean',
  'incomplete-inventory-is-indeterminate',
  'unresolved-dynamic-syntax-is-indeterminate',
];

describe('i18next interpolation branch count fictional corpus', () => {
  it('matches authored branch, namespace, variable and count labels one to one', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedCaseIds].sort());
    for (const example of corpus.cases) {
      const actual = observe(example);
      expect(
        oneToOneMatch(example.labels.observations, actual.observations),
        `${example.id}: diagnostic identity and counts must match one to one`,
      ).toBe(true);
      expect(actual.indeterminate, `${example.id}: indeterminate state`).toBe(
        example.labels.indeterminate,
      );
      expect(
        actual.serialized,
        `${example.id}: diagnostics must omit synthetic message bodies`,
      ).not.toMatch(/\{\{|\}\}/);
    }
  });

  it('keeps unresolved cases separate and rejects a count attributed to the wrong branch', () => {
    const scored = corpus.cases.filter(({ labels }) => !labels.indeterminate);
    const indeterminate = corpus.cases.filter(({ labels }) => labels.indeterminate);
    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    for (const example of scored) {
      const actual = observe(example).observations;
      const remaining = new Map<string, number>();
      for (const label of example.labels.observations) {
        const key = JSON.stringify(label);
        remaining.set(key, (remaining.get(key) ?? 0) + 1);
      }
      for (const item of actual) {
        const key = JSON.stringify(item);
        const count = remaining.get(key) ?? 0;
        if (count) {
          truePositives++;
          if (count === 1) remaining.delete(key);
          else remaining.set(key, count - 1);
        } else falsePositives++;
      }
      falseNegatives += [...remaining.values()].reduce((sum, count) => sum + count, 0);
    }
    const redistribution = corpus.cases.find(
      ({ id }) => id === 'redistributed-between-explicit-branches',
    )!;
    const actual = observe(redistribution).observations;
    const wrongBranch = { ...actual[0]!, branch: 'plural:other' };
    expect(
      oneToOneMatch([wrongBranch, ...redistribution.labels.observations.slice(1)], actual),
    ).toBe(false);
    const incomplete = corpus.cases.find(
      ({ id }) => id === 'incomplete-inventory-is-indeterminate',
    )!;
    const unresolved = corpus.cases.find(
      ({ id }) => id === 'unresolved-dynamic-syntax-is-indeterminate',
    )!;
    const resultFor = (example: CorpusCase) =>
      compareI18nextInterpolationCounts({
        file: 'synthetic-locales.json',
        source: example.source,
        target: example.target,
        sourceComplete: example.sourceComplete,
        targetComplete: example.targetComplete,
      });
    expect(resultFor(incomplete).diagnostics.map(({ code }) => code)).toEqual(['unpaired-branch']);
    expect(resultFor(unresolved).diagnostics.map(({ code }) => code)).toEqual([
      'unresolved-occurrences',
    ]);
    expect({
      precision: truePositives / (truePositives + falsePositives),
      recall: truePositives / (truePositives + falseNegatives),
      truePositives,
      falsePositives,
      falseNegatives,
      indeterminateCases: indeterminate.map(({ id }) => id),
    }).toEqual({
      precision: 1,
      recall: 1,
      truePositives: 5,
      falsePositives: 0,
      falseNegatives: 0,
      indeterminateCases: [
        'incomplete-inventory-is-indeterminate',
        'unresolved-dynamic-syntax-is-indeterminate',
      ],
    });
  });
});
