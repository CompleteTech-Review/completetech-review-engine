import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareLoopQueryPartitionBatches,
  type LoopQueryPartitionBatchesInput,
  type LoopQueryPartitionBatchesDiagnostic,
} from '../src/loop-query-partition-batches.js';

type Case = {
  id: string;
  input: LoopQueryPartitionBatchesInput;
  expected: ReturnType<typeof compareLoopQueryPartitionBatches>;
};

const path = new URL(
  '../../../fixtures/evaluation/partition-rounding-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as { version: number; cases: Case[] };

type Comparison = {
  id: string;
  expected: readonly LoopQueryPartitionBatchesDiagnostic[];
  actual: readonly LoopQueryPartitionBatchesDiagnostic[];
};

function score(comparisons: readonly Comparison[]) {
  let truePositives = 0;
  let falsePositives = 0;
  let misses = 0;
  for (const { expected, actual } of comparisons) {
    const remaining = [...expected];
    for (const diagnostic of actual) {
      const index = remaining.findIndex((label) => isDeepStrictEqual(label, diagnostic));
      if (index === -1) {
        falsePositives++;
      } else {
        remaining.splice(index, 1);
        truePositives++;
      }
    }
    misses += remaining.length;
  }
  const predicted = truePositives + falsePositives;
  const labeled = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: predicted ? truePositives / predicted : null,
    recall: labeled ? truePositives / labeled : null,
  };
}

describe('query partition rounding corpus v1', () => {
  it('pins the PR inventory and the number of increases or inconclusive outcome per PR', () => {
    expect(corpus.version).toBe(1);
    expect(
      corpus.cases.map(({ id, expected }) => [
        id,
        expected.status === 'complete' ? expected.diagnostics.length : expected.status,
      ]),
    ).toEqual([
      ['near-empty-groups', 1],
      ['two-split-sites', 2],
      ['unchanged-pr-total', 1],
      ['exact-multiples', 0],
      ['larger-batch-offsets-split', 0],
      ['unchanged-site-calls', 0],
      ['unequal-demand', 'inconclusive'],
      ['unknown-partition', 'inconclusive'],
    ]);
  });

  const results = corpus.cases.map(({ id, input, expected }) => ({
    id,
    expected,
    actual: compareLoopQueryPartitionBatches(input),
  }));

  it.each(results)('matches the full hand-written label for $id', ({ actual, expected }) => {
    expect(actual).toStrictEqual(expected);
  });

  const complete = results
    .filter(({ expected }) => expected.status === 'complete')
    .map(({ id, expected, actual }) => ({
      id,
      expected: expected.diagnostics,
      actual: actual.diagnostics,
    }));

  it('scores exact increases across complete PRs, including clean controls', () => {
    const result = score(complete);
    console.info('Partition rounding scores', result);
    expect(result).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a duplicate as an extra and a dropped result as a miss', () => {
    const duplicate = complete.map((pr) =>
      pr.id === 'two-split-sites' ? { ...pr, actual: [...pr.actual, pr.actual[0]!] } : pr,
    );
    expect(score(duplicate)).toEqual({
      truePositives: 4,
      falsePositives: 1,
      misses: 0,
      precision: 4 / 5,
      recall: 1,
    });

    const dropped = complete.map((pr) =>
      pr.id === 'two-split-sites' ? { ...pr, actual: pr.actual.slice(1) } : pr,
    );
    expect(score(dropped)).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 1,
      precision: 1,
      recall: 3 / 4,
    });
  });

  it('cannot use a duplicate to replace a different site in the same PR', () => {
    const replaced = complete.map((pr) =>
      pr.id === 'two-split-sites' ? { ...pr, actual: [pr.actual[0]!, pr.actual[0]!] } : pr,
    );
    expect(score(replaced)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 1,
      precision: 3 / 4,
      recall: 3 / 4,
    });
  });

  it('cannot credit an exact diagnostic reported on a different PR', () => {
    const moved = complete.find(({ id }) => id === 'near-empty-groups')!.actual;
    const misplaced = complete.map((pr) => {
      if (pr.id === 'near-empty-groups') return { ...pr, actual: [] };
      if (pr.id === 'exact-multiples') return { ...pr, actual: moved };
      return pr;
    });
    expect(score(misplaced)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 1,
      precision: 3 / 4,
      recall: 3 / 4,
    });
  });
});
