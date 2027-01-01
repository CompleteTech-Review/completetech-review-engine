import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareLoopBatchCapacity } from '../src/loop-batch-capacity.js';
import type { LoopQueryBatchSnapshot } from '../src/loop-query-batching.js';

type Case = {
  id: string;
  category: 'seeded' | 'clean' | 'unknown';
  callBudget: number;
  itemCount: number | null;
  beforeBatchSize: number;
  afterBatchSize: number;
  expectedNewlyExceedsBudget: boolean | null;
  expected: {
    lostCapacity: string;
    beforeSupportedItems: string;
    afterSupportedItems: string;
    beforeSpareItems: string | null;
    afterSpareItems: string | null;
    beforeCalls: number | null;
    afterCalls: number | null;
  };
};
type Corpus = { version: string; cases: Case[] };
type Label = { caseId: string; functionIdentity: string; siteIdentity: string };

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/batch-capacity-crossings-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'paired-headroom-exact-fit',
  'paired-headroom-one-item-excess',
  'falling-batch-same-calls',
  'already-over-budget-does-not-newly-cross',
  'missing-workload-is-unknown',
  'measured-zero-workload',
  'exact-product-beyond-safe-integer',
];

function snapshot(batchSize: number): LoopQueryBatchSnapshot {
  return {
    complete: true,
    sites: [
      {
        functionIdentity: 'fn-load-items',
        siteIdentity: 'query-items',
        functionName: 'loadItems',
        file: 'src/items.ts',
        line: 12,
        multiplicity: 'repeated',
        batchSize,
      },
    ],
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe('batch-capacity-crossings-corpus-v1');
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

function evaluate(item: Case) {
  return compareLoopBatchCapacity({
    before: snapshot(item.beforeBatchSize),
    after: snapshot(item.afterBatchSize),
    callBudget: item.callBudget,
    itemCount: item.itemCount,
  });
}

function score(actual: readonly Label[], expected: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex(
      (label) =>
        label.caseId === observation.caseId &&
        label.functionIdentity === observation.functionIdentity &&
        label.siteIdentity === observation.siteIdentity,
    );
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    falseNegatives: remaining.length,
  };
}

describe('loop batch capacity crossings corpus v1', () => {
  it('checks arithmetic and independently labeled crossings for every case', () => {
    const corpus = loadCorpus();
    const actualCrossings: Label[] = [];
    const expectedCrossings: Label[] = [];
    let unknownCases = 0;
    let cleanCases = 0;

    for (const item of corpus.cases) {
      const result = evaluate(item);
      expect(result.status, `${item.id}: status`).toBe('complete');
      expect(result.comparisons).toHaveLength(1);
      const comparison = result.comparisons[0]!;
      expect(comparison.newlyExceedsBudget, `${item.id}: independent crossing label`).toBe(
        item.expectedNewlyExceedsBudget,
      );
      expect(comparison).toMatchObject({
        lostCapacity: item.expected.lostCapacity,
        before: {
          supportedItems: item.expected.beforeSupportedItems,
          spareItems: item.expected.beforeSpareItems,
          calls: item.expected.beforeCalls,
        },
        after: {
          supportedItems: item.expected.afterSupportedItems,
          spareItems: item.expected.afterSpareItems,
          calls: item.expected.afterCalls,
        },
      });

      if (item.expectedNewlyExceedsBudget === null) {
        unknownCases++;
      } else if (item.category === 'clean') {
        cleanCases++;
      }
      if (comparison.newlyExceedsBudget === true) {
        actualCrossings.push({
          caseId: item.id,
          functionIdentity: comparison.functionIdentity,
          siteIdentity: comparison.siteIdentity,
        });
      }
      if (item.expectedNewlyExceedsBudget === true) {
        expectedCrossings.push({
          caseId: item.id,
          functionIdentity: 'fn-load-items',
          siteIdentity: 'query-items',
        });
      }
    }

    const counts = score(actualCrossings, expectedCrossings);
    const precisionDenominator = counts.truePositives + counts.falsePositives;
    const recallDenominator = counts.truePositives + counts.falseNegatives;
    expect(counts).toEqual({ truePositives: 1, falsePositives: 0, falseNegatives: 0 });
    expect({
      precision: counts.truePositives / precisionDenominator,
      recall: counts.truePositives / recallDenominator,
      precisionDenominator,
      recallDenominator,
      unknownCases,
      cleanCases,
    }).toEqual({
      precision: 1,
      recall: 1,
      precisionDenominator: 1,
      recallDenominator: 1,
      unknownCases: 1,
      cleanCases: 3,
    });
  });

  it('scores a perturbed expected case label as one false positive and one miss', () => {
    const item = loadCorpus().cases.find(({ id }) => id === 'paired-headroom-one-item-excess')!;
    const comparison = evaluate(item).comparisons[0]!;
    expect(item.expectedNewlyExceedsBudget).toBe(true);
    const observed = [
      {
        caseId: item.id,
        functionIdentity: comparison.functionIdentity,
        siteIdentity: comparison.siteIdentity,
      },
    ];
    const perturbed = [{ ...observed[0]!, caseId: 'paired-headroom-exact-fit' }];
    expect(score(observed, perturbed)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
    });
  });
});
