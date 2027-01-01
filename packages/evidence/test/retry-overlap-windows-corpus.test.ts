import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { assert, describe, expect, it } from 'vitest';
import {
  assessRetryTimeoutOverlapBudget,
  type RetryTimeoutOverlapBudgetInput,
  type RetryTimeoutOverlapInterval,
} from '../src/retry-timeout-overlap-budget.js';

type Result = ReturnType<typeof assessRetryTimeoutOverlapBudget>;
type Case = {
  id: keyof typeof countsByMs;
  input: RetryTimeoutOverlapBudgetInput;
  expected: Result;
};
type Positive = { id: string; witness: RetryTimeoutOverlapInterval };

// One count per [ms, ms + 1), starting at zero.
const countsByMs = {
  'adjacent-attempts': [1, 1, 1, 1, 1],
  'coincident-starts': [0, 2, 2, 1],
  'long-running-attempt': [1, 1, 2, 2, 3, 3, 2, 1, 1],
  'peak-at-limit': [1, 1, 2, 2, 2, 2, 1],
};

const path = new URL(
  '../../../fixtures/evaluation/retry-overlap-windows-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as { version: number; cases: Case[] };

// Check each millisecond directly, independently of the assessor's event sweep.
function checkTimeTable({ id, input, expected }: Case) {
  const { concurrencyLimit } = input;
  const attempts = input.attempts.map((attempt) => {
    assert.isDefined(attempt.workLifetimeMs);
    return { ...attempt, endMs: attempt.startMs + attempt.workLifetimeMs };
  });
  const counts = countsByMs[id];
  expect(Math.max(...attempts.map((a) => a.endMs)), id).toBe(counts.length);
  const rows = counts.map((_, ms) =>
    attempts
      .filter((a) => a.startMs <= ms && ms < a.endMs)
      .sort((a, b) => a.attemptId.localeCompare(b.attemptId)),
  );
  expect(
    rows.map((row) => row.length),
    id,
  ).toEqual(counts);

  function interval(startMs: number) {
    const active = rows[startMs];
    if (!active) return undefined;
    let endMs = startMs + 1;
    while (isDeepStrictEqual(rows[endMs], active)) endMs++;
    return {
      startMs,
      endMs,
      attemptIds: active.map((a) => a.attemptId),
      sources: active.map((a) => a.source),
    };
  }

  const peak = Math.max(...counts);
  const first = counts.findIndex((count) => count > concurrencyLimit);
  expect(expected.concurrencyLimit, id).toBe(concurrencyLimit);
  expect(expected.status, id).toBe(first === -1 ? 'within-limit' : 'exceeds-limit');
  expect(expected.peakOutstanding, id).toBe(peak);
  expect(expected.peakInterval, id).toStrictEqual(interval(counts.indexOf(peak)));
  expect(expected.firstExceeded, id).toStrictEqual(interval(first));
  expect(expected.unknownAttemptIds, id).toEqual([]);
}

function positives(id: string, result: Result): Positive[] {
  if (result.status !== 'exceeds-limit') return [];
  assert.isDefined(result.firstExceeded);
  return [{ id, witness: result.firstExceeded }];
}

function score(expected: Positive[], actual: Positive[]) {
  const remaining = [...expected];
  for (const positive of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, positive));
    if (index !== -1) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('ResilienceGuard retry overlap windows v1', () => {
  it('requires the four synthetic PRs and verifies the labels against their time tables', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((item) => item.id).sort()).toEqual(Object.keys(countsByMs).sort());
    for (const item of corpus.cases) checkTimeTable(item);
  });

  it.each(corpus.cases)(
    'matches the complete record for $id in either input order',
    ({ input, expected }) => {
      expect(assessRetryTimeoutOverlapBudget(input)).toStrictEqual(expected);
      expect(
        assessRetryTimeoutOverlapBudget({ ...input, attempts: input.attempts.toReversed() }),
      ).toStrictEqual(expected);
    },
  );

  it('scores the first excess by PR and witness and detects a changed boundary', () => {
    const expected = corpus.cases.flatMap((item) => positives(item.id, item.expected));
    const actual = corpus.cases.flatMap((item) =>
      positives(item.id, assessRetryTimeoutOverlapBudget(item.input)),
    );
    const metrics = score(expected, actual);
    console.info('Retry overlap first excess', metrics);
    expect(metrics).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const changed = expected.map((label) =>
      label.id === 'long-running-attempt'
        ? { ...label, witness: { ...label.witness, endMs: label.witness.endMs + 1 } }
        : label,
    );
    expect(score(changed, actual)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('consumes each match once and keeps identical witnesses on different PRs separate', () => {
    const [label] = corpus.cases.flatMap((item) => positives(item.id, item.expected));
    assert.isDefined(label);
    const other = { ...label, id: 'another-pr' };
    expect(score([label, other], [label, label])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
