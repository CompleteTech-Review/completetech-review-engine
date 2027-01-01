import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareRecordingRuleOrder,
  type RecordingRuleOrderInversion,
  type RecordingRuleOrderInventory,
} from '../src/recording-rule-order.js';

interface CorpusCase {
  readonly id: string;
  readonly base: RecordingRuleOrderInventory;
  readonly head: RecordingRuleOrderInventory;
  readonly expected: readonly RecordingRuleOrderInversion[];
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/recording-dependency-inversions-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { cases: readonly CorpusCase[] };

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

function scoreOneToOne(
  expected: readonly RecordingRuleOrderInversion[],
  actual: readonly RecordingRuleOrderInversion[],
) {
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

function observe(testCase: CorpusCase) {
  const result = compareRecordingRuleOrder({ base: testCase.base, head: testCase.head });
  expect(result.status, testCase.id).toBe('compared');
  if (result.status !== 'compared') throw new Error(`${testCase.id} must be comparable`);
  return result.inversions;
}

function reverseInventory(inventory: RecordingRuleOrderInventory): RecordingRuleOrderInventory {
  if (inventory.status !== 'complete') return inventory;
  return {
    ...inventory,
    rules: [...inventory.rules].reverse(),
    dependencies: [...inventory.dependencies].reverse(),
  };
}

describe('recording dependency inversion evaluation corpus', () => {
  it('matches the independently labeled edges one to one and scores clean cases', () => {
    const actual = corpus.cases.flatMap(observe);
    const expected = corpus.cases.flatMap((testCase) => testCase.expected);
    expect(scoreOneToOne(expected, actual)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    for (const testCase of corpus.cases.filter(({ expected: labels }) => labels.length === 0)) {
      expect(observe(testCase), testCase.id).toEqual([]);
    }
  });

  it('keeps the scored edges when rule and dependency arrays are reordered', () => {
    const original = corpus.cases.map(observe).flat();
    const permuted = corpus.cases.flatMap((testCase) =>
      observe({
        ...testCase,
        base: reverseInventory(testCase.base),
        head: reverseInventory(testCase.head),
      }),
    );
    expect(
      scoreOneToOne(
        corpus.cases.flatMap(({ expected }) => expected),
        permuted,
      ),
    ).toEqual(
      scoreOneToOne(
        corpus.cases.flatMap(({ expected }) => expected),
        original,
      ),
    );
    expect(permuted.map(stable).sort()).toEqual(original.map(stable).sort());
  });
});
