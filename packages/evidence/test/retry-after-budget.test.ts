import { describe, expect, it } from 'vitest';
import {
  assessRetryAfterBudgets,
  RETRY_AFTER_BUDGET_VERSION,
  type RetryAfterBudgetInput,
} from '../src/retry-after-budget.js';

const source = { repository: 'repo', revision: 'abc123', path: 'src/retry.ts', line: 24 };
const baseInput: RetryAfterBudgetInput = {
  source,
  attemptsUsed: 1,
  totalAttempts: 3,
  elapsedMs: 100,
  backoffDelayMs: 25,
  minRetryDelayMs: 40,
  perAttemptMs: 60,
  deadlineMs: 250,
};

const run = (inputs: unknown[]) => assessRetryAfterBudgets(inputs as RetryAfterBudgetInput[]);

describe('retry-after budget assessment', () => {
  it('accepts an exact fit when projected completion equals the deadline', () => {
    const result = run([{ ...baseInput, deadlineMs: 200 }]);
    expect(result.validatorVersion).toBe(RETRY_AFTER_BUDGET_VERSION);
    expect(result.checks[0]).toEqual({
      status: 'fits',
      source,
      attemptsUsed: 1,
      totalAttempts: 3,
      remainingAttempts: 2,
      elapsedMs: 100,
      backoffDelayMs: 25,
      minRetryDelayMs: 40,
      requiredDelayMs: 40,
      delaySource: 'min-retry-delay',
      nextAttemptStartMs: 140,
      projectedCompletionMs: 200,
      deadlineMs: 200,
      remainingBudgetMs: 0,
      excessMs: 0,
      limitingSource: 'min-retry-delay',
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_AFTER_BUDGET_VERSION,
    });
  });

  it('reports remaining budget and delay source when backoff dominates or ties', () => {
    const [backoffWins, tied] = run([
      { ...baseInput, backoffDelayMs: 50, minRetryDelayMs: 20, deadlineMs: 250 },
      { ...baseInput, backoffDelayMs: 30, minRetryDelayMs: 30, deadlineMs: 250 },
    ]).checks;

    expect(backoffWins).toMatchObject({
      status: 'fits',
      requiredDelayMs: 50,
      delaySource: 'backoff',
      limitingSource: 'backoff',
      nextAttemptStartMs: 150,
      projectedCompletionMs: 210,
      remainingBudgetMs: 40,
      excessMs: 0,
    });

    expect(tied).toMatchObject({
      status: 'fits',
      requiredDelayMs: 30,
      delaySource: 'tied',
      limitingSource: 'backoff-and-min-delay',
      nextAttemptStartMs: 130,
      projectedCompletionMs: 190,
      remainingBudgetMs: 60,
      excessMs: 0,
    });
  });

  it('reports insufficient time when a minimum retry delay larger than backoff exceeds the deadline', () => {
    const check = run([{ ...baseInput, backoffDelayMs: 25, minRetryDelayMs: 100, deadlineMs: 250 }])
      .checks[0];

    expect(check).toMatchObject({
      status: 'exceeds',
      source,
      requiredDelayMs: 100,
      delaySource: 'min-retry-delay',
      nextAttemptStartMs: 200,
      projectedCompletionMs: 260,
      deadlineMs: 250,
      remainingBudgetMs: 0,
      excessMs: 10,
      limitingSource: 'deadline',
      reason: 'deadline-exceeded',
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_AFTER_BUDGET_VERSION,
    });
  });

  it('reports insufficient time when elapsed time is already past the deadline', () => {
    const check = run([
      { ...baseInput, elapsedMs: 300, backoffDelayMs: 0, minRetryDelayMs: 0, deadlineMs: 250 },
    ]).checks[0];

    expect(check).toMatchObject({
      status: 'exceeds',
      nextAttemptStartMs: 300,
      projectedCompletionMs: 360,
      remainingBudgetMs: 0,
      excessMs: 110,
      limitingSource: 'deadline',
      reason: 'deadline-exceeded',
    });
  });

  it('distinguishes already exhausted attempts from insufficient time', () => {
    const [atLimit, overLimit, missingTiming] = run([
      { ...baseInput, attemptsUsed: 3, totalAttempts: 3 },
      { ...baseInput, attemptsUsed: 4, totalAttempts: 3 },
      { source, attemptsUsed: 2, totalAttempts: 2 },
    ]).checks;

    for (const check of [atLimit, overLimit]) {
      expect(check).toMatchObject({
        status: 'exhausted',
        source,
        remainingAttempts: 0,
        limitingSource: 'attempt-limit',
        reason: 'attempts-exhausted',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_AFTER_BUDGET_VERSION,
      });
    }
    expect(missingTiming).toMatchObject({
      status: 'exhausted',
      attemptsUsed: 2,
      totalAttempts: 2,
      remainingAttempts: 0,
      limitingSource: 'attempt-limit',
      reason: 'attempts-exhausted',
    });
  });

  it('reports missing timing or source evidence as unknown', () => {
    const incomplete = [
      { ...baseInput, deadlineMs: undefined },
      { ...baseInput, elapsedMs: undefined },
      { ...baseInput, backoffDelayMs: undefined },
      { ...baseInput, minRetryDelayMs: undefined },
      { ...baseInput, perAttemptMs: undefined },
      { ...baseInput, attemptsUsed: undefined },
      { ...baseInput, totalAttempts: undefined },
      { ...baseInput, totalAttempts: 0 },
      { ...baseInput, attemptsUsed: -1 },
      { ...baseInput, deadlineMs: -1 },
      { ...baseInput, source: undefined },
    ];

    for (const input of incomplete) {
      expect(run([input]).checks[0]).toMatchObject({
        status: 'unknown',
        reason: 'missing-evidence',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_AFTER_BUDGET_VERSION,
      });
    }
  });

  it('reports unsafe integer sums as unknown', () => {
    const [delayOverflow, attemptOverflow] = run([
      {
        ...baseInput,
        elapsedMs: Number.MAX_SAFE_INTEGER,
        backoffDelayMs: 1,
        minRetryDelayMs: 0,
        perAttemptMs: 10,
      },
      {
        ...baseInput,
        elapsedMs: Number.MAX_SAFE_INTEGER - 5,
        backoffDelayMs: 5,
        minRetryDelayMs: 0,
        perAttemptMs: 1,
      },
    ]).checks;

    expect(delayOverflow).toMatchObject({ status: 'unknown', reason: 'unsafe-arithmetic' });
    expect(attemptOverflow).toMatchObject({ status: 'unknown', reason: 'unsafe-arithmetic' });
  });

  it('copies source references and rejects malformed normalized input', () => {
    const mutableSource = { ...source };
    const check = run([{ ...baseInput, source: mutableSource }]).checks[0];
    mutableSource.path = 'mutated.ts';
    expect(check?.source?.path).toBe('src/retry.ts');

    expect(() => run(Array(1001).fill(baseInput))).toThrow('invalid normalized input');
    expect(() => run([null])).toThrow('invalid normalized input');
    expect(() => run([[baseInput]])).toThrow('invalid normalized input');
    expect(() => run([{ ...baseInput, source: { ...source, path: '../escape.ts' } }])).toThrow(
      'invalid normalized input',
    );
    expect(() => run([{ ...baseInput, source: { ...source, line: 0 } }])).toThrow(
      'invalid normalized input',
    );
    expect(() => assessRetryAfterBudgets({} as unknown as RetryAfterBudgetInput[])).toThrow(
      'invalid normalized input',
    );
  });

  it('accepts zero-duration exact fit boundaries', () => {
    expect(
      run([
        {
          ...baseInput,
          elapsedMs: 0,
          backoffDelayMs: 0,
          minRetryDelayMs: 0,
          perAttemptMs: 0,
          deadlineMs: 0,
        },
      ]).checks[0],
    ).toMatchObject({
      status: 'fits',
      requiredDelayMs: 0,
      delaySource: 'tied',
      nextAttemptStartMs: 0,
      projectedCompletionMs: 0,
      deadlineMs: 0,
      remainingBudgetMs: 0,
      excessMs: 0,
      limitingSource: 'backoff-and-min-delay',
    });
  });
});
