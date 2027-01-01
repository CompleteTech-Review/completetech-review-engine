import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  assessRetryAfterTailFeasibility,
  type RetryAfterTailFeasibilityInput,
} from '../src/retry-after-tail-feasibility.js';

const source = { repository: 'shop', revision: 'r1', path: 'src/client.ts', line: 12 };
const budget = {
  source,
  attemptsUsed: 1,
  totalAttempts: 4,
  elapsedMs: 10,
  backoffDelayMs: 5,
  minRetryDelayMs: 10,
  perAttemptMs: 20,
  deadlineMs: 100,
};
const run = (inputs: unknown[]) =>
  assessRetryAfterTailFeasibility(inputs as RetryAfterTailFeasibilityInput[]);

describe('retry-after tail feasibility', () => {
  it('counts the first wait once and reports the first later prefix crossing', () => {
    const [check] = run([{ budget, retryDelayBoundsMs: [{ max: 30 }, { max: 5 }] }]).checks;
    expect(check).toMatchObject({
      status: 'later-shortfall',
      source,
      firstCrossingAttempt: 4,
      crossingPrefixMs: 115,
      deadlineMs: 100,
      excessMs: 15,
      budgetCheck: { requiredDelayMs: 10, delaySource: 'min-retry-delay', nextAttemptStartMs: 20 },
      evidenceLevel: 'static_tool',
    });
  });

  it('preserves backoff and retry-after delay source attribution', () => {
    const checks = run([
      {
        budget: { ...budget, backoffDelayMs: 25, minRetryDelayMs: 10 },
        retryDelayBoundsMs: [{ max: 0 }, { max: 0 }],
      },
      {
        budget: { ...budget, backoffDelayMs: 5, minRetryDelayMs: 25 },
        retryDelayBoundsMs: [{ max: 0 }, { max: 0 }],
      },
    ]).checks;
    const backoff = checks[0]!;
    const server = checks[1]!;
    expect(backoff.budgetCheck).toMatchObject({ delaySource: 'backoff', requiredDelayMs: 25 });
    expect(server.budgetCheck).toMatchObject({
      delaySource: 'min-retry-delay',
      requiredDelayMs: 25,
    });
  });

  it('distinguishes exhausted attempts, next attempt over deadline, and exact or later fits', () => {
    const checks = run([
      { budget: { ...budget, attemptsUsed: 4 } },
      { budget: { ...budget, deadlineMs: 39 }, retryDelayBoundsMs: [{ max: 0 }, { max: 0 }] },
      { budget: { ...budget, totalAttempts: 2, deadlineMs: 40 }, retryDelayBoundsMs: [] },
      { budget, retryDelayBoundsMs: [{ max: 0 }, { max: 0 }] },
    ]).checks;
    expect(checks.map(({ status }) => status)).toEqual([
      'exhausted',
      'next-attempt-exceeds',
      'fits',
      'fits',
    ]);
  });

  it('reports missing bounds, inconsistent counts, and unsafe schedule totals as unknown', () => {
    const checks = run([
      { budget },
      { budget, retryDelayBoundsMs: [{ max: 0 }] },
      {
        budget: { ...budget, perAttemptMs: 1, deadlineMs: Number.MAX_SAFE_INTEGER },
        retryDelayBoundsMs: [{ max: Number.MAX_SAFE_INTEGER }, { max: 0 }],
      },
    ]).checks;
    expect(checks.map(({ reason }) => reason)).toEqual([
      'missing-evidence',
      'inconsistent-attempt-count',
      'unsafe-arithmetic',
    ]);
  });

  it('handles a schedule with no later retries and rejects malformed containers', () => {
    expect(
      run([
        {
          budget: { ...budget, totalAttempts: 2 },
          retryDelayBoundsMs: [],
        },
      ]).checks[0],
    ).toMatchObject({ status: 'fits' });
    expect(() => run([{ budget, retryDelayBoundsMs: [null] }])).toThrow('invalid normalized input');
  });

  it('scores seeded and clean fixture labels by policy location and crossing attempt', () => {
    const corpus = JSON.parse(
      readFileSync(
        fileURLToPath(
          new URL(
            '../../../fixtures/evaluation/retry-after-tail-feasibility-v1/corpus.json',
            import.meta.url,
          ),
        ),
        'utf8',
      ),
    ) as {
      cases: {
        kind: string;
        input: RetryAfterTailFeasibilityInput;
        expected: { path: string; line: number; crossingAttempt: number }[];
        uncertainty: unknown[];
      }[];
    };
    const actual = run(corpus.cases.map(({ input }) => input));
    let tp = 0;
    let fp = 0;
    let misses = 0;
    for (const [index, item] of corpus.cases.entries()) {
      const check = actual.checks[index]!;
      const observed =
        check.status === 'later-shortfall' || check.status === 'next-attempt-exceeds'
          ? [
              {
                path: check.source?.path,
                line: check.source?.line,
                crossingAttempt: check.firstCrossingAttempt,
              },
            ]
          : [];
      const labels = [...item.expected];
      for (const finding of observed) {
        const match = labels.findIndex(
          (label) => JSON.stringify(label) === JSON.stringify(finding),
        );
        if (match >= 0) {
          tp++;
          labels.splice(match, 1);
        } else fp++;
      }
      misses += labels.length;
      expect(item.uncertainty).toEqual([]);
      if (item.kind === 'clean') expect(check.status).toBe('fits');
    }
    const precision = tp / (tp + fp || 1);
    const recall = tp / (tp + misses || 1);
    expect({ tp, fp, misses, precision, recall }).toEqual({
      tp: 2,
      fp: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });
});
