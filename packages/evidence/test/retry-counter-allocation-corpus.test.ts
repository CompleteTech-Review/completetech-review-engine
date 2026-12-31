import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  assessRetryErrorBudgetAllocation,
  type RetryErrorBudgetAllocationInput,
  type RetryErrorBudgetAllocationResult,
} from '../src/retry-error-budget-allocation.js';

type CorpusCase = {
  id: string;
  input: Required<RetryErrorBudgetAllocationInput>;
  expected: RetryErrorBudgetAllocationResult;
};

const path = new URL(
  '../../../fixtures/evaluation/retry-counter-allocation-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as { version: number; cases: CorpusCase[] };

function caseById(id: string) {
  return corpus.cases.find((item) => item.id === id)!;
}

function witnesses(caseId: string, result: RetryErrorBudgetAllocationResult) {
  return result.diagnostics.map((diagnostic) => ({ caseId, status: result.status, ...diagnostic }));
}

type Witness = ReturnType<typeof witnesses>[number];

function score(expected: readonly Witness[], observed: readonly Witness[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const witness of observed) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, witness));
    if (index === -1) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return {
    truePositives,
    falsePositives: observed.length - truePositives,
    misses: remaining.length,
    precision: observed.length ? truePositives / observed.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('ResilienceGuard retry counter allocation corpus v1', () => {
  it('requires the complete set of unique v1 cases', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'exact-fit',
        'one-excess-retry',
        'terminal-zero',
        'three-counters-exceed',
        'initial-only',
        'terminal-retry',
        'enforced-clamp',
        'unsupported-reset',
        'unconfirmed-counters',
        'unconfirmed-initial',
        'largest-safe-fit',
        'unsafe-initial-attempt',
        'unsafe-retry-sum',
      ].sort(),
    );
  });

  it.each([
    ['exact-fit', 'one-excess-retry'],
    ['terminal-zero', 'three-counters-exceed'],
  ])('keeps the limit and largest counter equal for %s and %s', (fitId, excessId) => {
    const fit = caseById(fitId);
    const excess = caseById(excessId);
    const largest = ({ input }: CorpusCase) =>
      Math.max(...input.errorBudgets.map(({ maxRetries }) => maxRetries));
    expect(largest(fit)).toBe(largest(excess));
    expect(fit.input.maxTotalAttempts).toBe(excess.input.maxTotalAttempts);
    expect(fit.expected.combinedAttemptBound).toBeLessThanOrEqual(fit.input.maxTotalAttempts);
    expect(excess.expected.combinedAttemptBound).toBe(excess.input.maxTotalAttempts + 1);
  });

  it.each(corpus.cases)(
    'matches all bounds and diagnostics for $id in either order',
    ({ input, expected }) => {
      const snapshot = structuredClone(input);
      expect(assessRetryErrorBudgetAllocation(input)).toStrictEqual(expected);
      expect(input).toStrictEqual(snapshot);
      const reversed = { ...input, errorBudgets: input.errorBudgets.toReversed() };
      expect(assessRetryErrorBudgetAllocation(reversed)).toStrictEqual(expected);
    },
  );

  it('scores confirmed excess separately from inconclusive diagnostics', () => {
    const expected = corpus.cases.flatMap(({ id, expected }) => witnesses(id, expected));
    const observed = corpus.cases.flatMap(({ id, input }) =>
      witnesses(id, assessRetryErrorBudgetAllocation(input)),
    );

    const excess = ({ status, code }: Witness) =>
      status === 'exceeds-budget' && code === 'combined-bound-exceeds-limit';
    const inconclusive = ({ status }: Witness) => status === 'inconclusive';
    const scores = {
      confirmedExcess: score(expected.filter(excess), observed.filter(excess)),
      inconclusive: score(expected.filter(inconclusive), observed.filter(inconclusive)),
    };
    console.info('Retry counter allocation v1', scores);
    expect(scores.confirmedExcess).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(scores.inconclusive).toEqual({
      truePositives: 7,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a mislabelled source as a miss and an extra, and consumes each label once', () => {
    const { id, input, expected } = caseById('one-excess-retry');
    const labels = witnesses(id, expected);
    const observed = witnesses(id, assessRetryErrorBudgetAllocation(input));
    const wrongLine = labels.map((label) => ({
      ...label,
      sources: label.sources.map((source) => ({ ...source, line: source.line + 1 })),
    }));
    expect(score(wrongLine, observed)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
    expect(score(labels, [...observed, ...observed])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
  });
});
