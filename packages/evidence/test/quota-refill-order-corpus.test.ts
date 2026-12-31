import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  assessRetryQuotaRefillBoundaries,
  type RetryQuotaRefillBoundaryCheck,
  type RetryQuotaRefillBoundaryInput,
} from '../src/retry-quota-refill-boundaries.js';

type Label =
  | { status: 'exceeds'; firstDeficitAt: number; deficit: number; competingOperationIds: string[] }
  | { status: 'fits'; endingBalance: number }
  | { status: 'unknown'; reason: NonNullable<RetryQuotaRefillBoundaryCheck['reason']> };

interface Case {
  id: string;
  input: RetryQuotaRefillBoundaryInput;
  expected: Label;
}

const path = new URL(
  '../../../fixtures/evaluation/quota-refill-order-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as {
  version: number;
  corpusId: string;
  cases: Case[];
};

function replay({ input }: Case) {
  const { check } = assessRetryQuotaRefillBoundaries(input);
  // The helper returns operations from every batch, without their timestamps.
  const times = new Map(input.demands.map(({ operationId, at }) => [operationId, at]));
  const { operations, refills, validatorVersion, evidenceLevel, ...result } = check;
  expect(validatorVersion).toBe('1.0.0');
  expect(evidenceLevel).toBe('static_tool');
  expect(refills).toEqual(input.refills.map(({ at, amount, source }) => ({ at, amount, source })));
  expect(operations).toHaveLength(input.demands.length);
  for (const { operationId, amount, source } of input.demands) {
    expect(operations).toContainEqual({ operationId, demand: amount, source });
  }
  if (result.status !== 'exceeds') return result;
  return {
    ...result,
    competingOperationIds: operations
      .map(({ operationId }) => operationId)
      .filter((id) => times.get(id) === result.firstDeficitAt)
      .sort(),
  };
}

// Each bucket can produce at most one first deficit. Match only within its case.
function score(rows: { expected: Label; actual: ReturnType<typeof replay> }[]) {
  let truePositives = 0;
  let predicted = 0;
  let labeled = 0;
  let sufficient = 0;
  const unknownReasons: Record<string, number> = {};
  for (const { expected, actual } of rows) {
    if (expected.status === 'unknown') {
      unknownReasons[expected.reason] = (unknownReasons[expected.reason] ?? 0) + 1;
      continue;
    }
    if (expected.status === 'fits') sufficient++;
    else labeled++;
    if (actual.status === 'exceeds') {
      predicted++;
      if (isDeepStrictEqual(actual, expected)) truePositives++;
    }
  }
  return {
    truePositives,
    falsePositives: predicted - truePositives,
    misses: labeled - truePositives,
    predicted,
    labeled,
    precision: predicted ? truePositives / predicted : null,
    recall: labeled ? truePositives / labeled : null,
    sufficient,
    unknownReasons,
  };
}

describe('quota refill order corpus v1', () => {
  it('keeps the versioned case set and varies only refill timing in the paired sequences', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.corpusId).toBe('quota-refill-order-corpus-v1');
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'just-before',
      'same-time-before',
      'same-time-after',
      'just-after',
      'same-time-unspecified',
      'same-time-conflict',
      'clipped-before-later-batches',
      'empty-at-zero',
      'empty-then-refilled',
      'safe-limit',
      'unsafe-refill-sum',
      'unsafe-batch-sum',
      'missing-refill-source',
    ]);
    const { refills, ...common } = corpus.cases[0]!.input;
    const refill = refills[0]!;
    const at = common.demands.find(({ operationId }) => operationId === 'read')!.at;
    const variants = [
      { ...refill, at: at - 1 },
      { ...refill, at, demandOrder: 'before' },
      { ...refill, at, demandOrder: 'after' },
      { ...refill, at: at + 1 },
      { ...refill, at },
    ];
    expect(corpus.cases.slice(0, variants.length).map(({ input }) => input)).toEqual(
      variants.map((variant) => ({ ...common, refills: [variant] })),
    );
  });

  it.each(corpus.cases)('matches the independent label for $id in either demand order', (item) => {
    expect(replay(item)).toStrictEqual(item.expected);
    const input = { ...item.input, demands: [...item.input.demands].reverse() };
    expect(replay({ ...item, input })).toStrictEqual(item.expected);
  });

  it('scores exact first deficits once per sequence and separates unknown evidence', () => {
    const metrics = score(
      corpus.cases.map((item) => ({ expected: item.expected, actual: replay(item) })),
    );
    console.info('Quota refill order v1', metrics);
    expect(metrics).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      predicted: 4,
      labeled: 4,
      precision: 1,
      recall: 1,
      sufficient: 4,
      unknownReasons: { 'ambiguous-timestamp': 2, 'unsafe-arithmetic': 2, 'missing-evidence': 1 },
    });
  });

  it('withholds credit for a missing competitor, wrong shortfall or later batch', () => {
    const item = corpus.cases.find(({ id }) => id === 'clipped-before-later-batches')!;
    const actual = replay(item);
    if (!('competingOperationIds' in actual)) throw new Error('Expected a competing batch');
    const { expected } = item;
    expect(score([{ expected, actual }]).truePositives).toBe(1);
    const later = item.input.demands.find(({ operationId }) => operationId === 'later')!;
    expect(later.at).toBeGreaterThan(actual.firstDeficitAt!);
    for (const altered of [
      { ...actual, competingOperationIds: actual.competingOperationIds.slice(1) },
      { ...actual, deficit: actual.deficit! + 1 },
      { ...actual, firstDeficitAt: later.at },
      { ...actual, firstDeficitAt: later.at, competingOperationIds: [later.operationId] },
    ]) {
      expect(score([{ expected, actual: altered }])).toMatchObject({
        truePositives: 0,
        falsePositives: 1,
        misses: 1,
        precision: 0,
        recall: 0,
      });
    }
  });
});
