import { describe, expect, it } from 'vitest';
import {
  assessRetryAfterDateClockFits,
  RETRY_AFTER_DATE_CLOCK_FIT_VERSION,
  RETRY_AFTER_DATE_CLOCK_OFFSET_CONVENTION,
  type RetryAfterDateClockFitInput,
} from '../src/retry-after-date-clock-fit.js';

const source = { repository: 'repo', revision: 'abc123', path: 'src/retry.ts', line: 42 };
const baseInput: RetryAfterDateClockFitInput = {
  source,
  attemptsUsed: 1,
  totalAttempts: 3,
  elapsedMs: 100,
  backoffDelayMs: 25,
  perAttemptMs: 60,
  deadlineMs: 300,
  serverDateMs: 1_000,
  retryDateMs: 1_100,
  localReceiptMs: 1_010,
  minClockOffsetMs: -10,
  maxClockOffsetMs: 10,
};

const run = (inputs: unknown[]) =>
  assessRetryAfterDateClockFits(inputs as RetryAfterDateClockFitInput[]);

describe('retry-after date clock fit assessment', () => {
  it('computes wait bounds under server-minus-local sign convention and reports definite fit', () => {
    const result = run([baseInput]);
    expect(result.validatorVersion).toBe(RETRY_AFTER_DATE_CLOCK_FIT_VERSION);
    expect(result.clockOffsetConvention).toBe(RETRY_AFTER_DATE_CLOCK_OFFSET_CONVENTION);
    // serverReceiptMs in [1010 - 10, 1010 + 10] = [1000, 1020]
    // remaining wait to 1100 in [80, 100]
    // min completion: 100 + 80 + 60 = 240 <= 300 (fits, remaining 60)
    // max completion: 100 + 100 + 60 = 260 <= 300 (fits, remaining 40)
    expect(result.checks[0]).toMatchObject({
      status: 'fits',
      source,
      clockOffsetConvention: 'server-minus-local-ms',
      serverDateMs: 1_000,
      retryDateMs: 1_100,
      localReceiptMs: 1_010,
      minClockOffsetMs: -10,
      maxClockOffsetMs: 10,
      serverDeclaredWaitMs: 100,
      minWaitMs: 80,
      maxWaitMs: 100,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_AFTER_DATE_CLOCK_FIT_VERSION,
    });
    expect(result.checks[0]?.minWaitCheck).toMatchObject({
      status: 'fits',
      minRetryDelayMs: 80,
      requiredDelayMs: 80,
      delaySource: 'min-retry-delay',
      projectedCompletionMs: 240,
      remainingBudgetMs: 60,
    });
    expect(result.checks[0]?.maxWaitCheck).toMatchObject({
      status: 'fits',
      minRetryDelayMs: 100,
      requiredDelayMs: 100,
      delaySource: 'min-retry-delay',
      projectedCompletionMs: 260,
      remainingBudgetMs: 40,
    });
  });

  it('handles positive skew (server ahead of local) reducing remaining wait', () => {
    const check = run([
      {
        ...baseInput,
        minClockOffsetMs: 40,
        maxClockOffsetMs: 60,
        deadlineMs: 250,
      },
    ]).checks[0];

    // serverReceiptMs in [1050, 1070] => remaining wait in [30, 50]
    // completion in [100 + 30 + 60, 100 + 50 + 60] = [190, 210] <= 250
    expect(check).toMatchObject({
      status: 'fits',
      minWaitMs: 30,
      maxWaitMs: 50,
    });
  });

  it('handles negative skew (server behind local) increasing remaining wait', () => {
    const check = run([
      {
        ...baseInput,
        minClockOffsetMs: -60,
        maxClockOffsetMs: -40,
        deadlineMs: 280,
      },
    ]).checks[0];

    // serverReceiptMs in [950, 970] => remaining wait in [130, 150]
    // completion in [100 + 130 + 60, 100 + 150 + 60] = [290, 310] > 280
    expect(check).toMatchObject({
      status: 'exceeds',
      reason: 'deadline-exceeded',
      minWaitMs: 130,
      maxWaitMs: 150,
    });
    expect(check?.minWaitCheck).toMatchObject({ status: 'exceeds', excessMs: 10 });
    expect(check?.maxWaitCheck).toMatchObject({ status: 'exceeds', excessMs: 30 });
  });

  it('reports uncertain when clock offset bounds cross the deadline', () => {
    const check = run([{ ...baseInput, deadlineMs: 250 }]).checks[0];

    // min completion: 240 <= 250 (fits); max completion: 260 > 250 (exceeds)
    expect(check).toMatchObject({
      status: 'uncertain',
      reason: 'clock-uncertainty-crosses-deadline',
      minWaitMs: 80,
      maxWaitMs: 100,
    });
    expect(check?.minWaitCheck).toMatchObject({ status: 'fits', remainingBudgetMs: 10 });
    expect(check?.maxWaitCheck).toMatchObject({ status: 'exceeds', excessMs: 10 });
  });

  it('treats exact deadline equality on the upper bound as a definite fit', () => {
    const check = run([{ ...baseInput, deadlineMs: 260 }]).checks[0];

    // max completion: 260 === 260 (fits, remaining 0)
    expect(check).toMatchObject({
      status: 'fits',
      minWaitMs: 80,
      maxWaitMs: 100,
    });
    expect(check?.maxWaitCheck).toMatchObject({
      status: 'fits',
      projectedCompletionMs: 260,
      deadlineMs: 260,
      remainingBudgetMs: 0,
      excessMs: 0,
    });
  });

  it('reports uncertain when exact equality holds at the lower bound and max bound exceeds', () => {
    const check = run([{ ...baseInput, deadlineMs: 240 }]).checks[0];

    // min completion: 240 === 240 (fits, remaining 0); max completion: 260 > 240 (exceeds by 20)
    expect(check).toMatchObject({
      status: 'uncertain',
      reason: 'clock-uncertainty-crosses-deadline',
    });
    expect(check?.minWaitCheck).toMatchObject({
      status: 'fits',
      projectedCompletionMs: 240,
      remainingBudgetMs: 0,
    });
    expect(check?.maxWaitCheck).toMatchObject({
      status: 'exceeds',
      projectedCompletionMs: 260,
      excessMs: 20,
    });
  });

  it('handles equal server and retry dates and clamps past dates to zero', () => {
    const [equalDates, pastDates, straddlingZero] = run([
      {
        ...baseInput,
        serverDateMs: 1_000,
        retryDateMs: 1_000,
        localReceiptMs: 1_000,
        minClockOffsetMs: 0,
        maxClockOffsetMs: 0,
        backoffDelayMs: 20,
        deadlineMs: 180,
      },
      {
        ...baseInput,
        serverDateMs: 1_000,
        retryDateMs: 900,
        localReceiptMs: 1_050,
        minClockOffsetMs: -20,
        maxClockOffsetMs: 20,
        backoffDelayMs: 15,
        deadlineMs: 200,
      },
      {
        ...baseInput,
        serverDateMs: 1_000,
        retryDateMs: 1_020,
        localReceiptMs: 1_020,
        minClockOffsetMs: -30,
        maxClockOffsetMs: 30,
        backoffDelayMs: 10,
        deadlineMs: 200,
      },
    ]).checks;

    expect(equalDates).toMatchObject({
      status: 'fits',
      serverDeclaredWaitMs: 0,
      minWaitMs: 0,
      maxWaitMs: 0,
    });
    expect(equalDates?.minWaitCheck).toMatchObject({
      requiredDelayMs: 20,
      delaySource: 'backoff',
      projectedCompletionMs: 180,
      remainingBudgetMs: 0,
    });

    expect(pastDates).toMatchObject({
      status: 'fits',
      serverDeclaredWaitMs: 0,
      minWaitMs: 0,
      maxWaitMs: 0,
    });
    expect(pastDates?.maxWaitCheck).toMatchObject({
      requiredDelayMs: 15,
      delaySource: 'backoff',
    });

    // serverReceiptMs in [990, 1050] => raw wait in [-30, 30] => clamped to [0, 30]
    expect(straddlingZero).toMatchObject({
      status: 'fits',
      serverDeclaredWaitMs: 20,
      minWaitMs: 0,
      maxWaitMs: 30,
    });
  });

  it('respects backoff dominance when backoff exceeds both wait endpoints', () => {
    const check = run([
      {
        ...baseInput,
        backoffDelayMs: 120,
        deadlineMs: 280,
      },
    ]).checks[0];

    // minWaitMs=80, maxWaitMs=100, both < backoffDelayMs=120
    expect(check).toMatchObject({
      status: 'fits',
      minWaitMs: 80,
      maxWaitMs: 100,
    });
    expect(check?.minWaitCheck).toMatchObject({
      requiredDelayMs: 120,
      delaySource: 'backoff',
      limitingSource: 'backoff',
      projectedCompletionMs: 280,
      remainingBudgetMs: 0,
    });
    expect(check?.maxWaitCheck).toMatchObject({
      requiredDelayMs: 120,
      delaySource: 'backoff',
      limitingSource: 'backoff',
      projectedCompletionMs: 280,
      remainingBudgetMs: 0,
    });
  });

  it('reports exhausted attempts even when date and offset fields are omitted', () => {
    const [atLimit, missingDates] = run([
      { ...baseInput, attemptsUsed: 3, totalAttempts: 3 },
      { source, attemptsUsed: 2, totalAttempts: 2 },
    ]).checks;

    for (const check of [atLimit, missingDates]) {
      expect(check).toMatchObject({
        status: 'exhausted',
        source,
        clockOffsetConvention: 'server-minus-local-ms',
        reason: 'attempts-exhausted',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_AFTER_DATE_CLOCK_FIT_VERSION,
      });
    }
  });

  it('reports missing or invalid bounds and timing evidence as unknown', () => {
    const missing = [
      { ...baseInput, source: undefined },
      { ...baseInput, attemptsUsed: undefined },
      { ...baseInput, totalAttempts: undefined },
      { ...baseInput, serverDateMs: undefined },
      { ...baseInput, retryDateMs: undefined },
      { ...baseInput, localReceiptMs: undefined },
      { ...baseInput, minClockOffsetMs: undefined },
      { ...baseInput, maxClockOffsetMs: undefined },
      { ...baseInput, serverDateMs: 1.5 },
      { ...baseInput, retryDateMs: Number.NaN },
      { ...baseInput, minClockOffsetMs: Number.POSITIVE_INFINITY },
      { ...baseInput, elapsedMs: undefined },
      { ...baseInput, backoffDelayMs: undefined },
      { ...baseInput, perAttemptMs: undefined },
      { ...baseInput, deadlineMs: undefined },
    ];

    for (const input of missing) {
      expect(run([input]).checks[0]).toMatchObject({
        status: 'unknown',
        reason: 'missing-evidence',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_AFTER_DATE_CLOCK_FIT_VERSION,
      });
    }

    expect(
      run([{ ...baseInput, minClockOffsetMs: 20, maxClockOffsetMs: 10 }]).checks[0],
    ).toMatchObject({
      status: 'unknown',
      reason: 'invalid-clock-offset-bounds',
    });
  });

  it('reports unsafe integer arithmetic as unknown', () => {
    const [receiptOverflow, waitOverflow, serverDeltaOverflow, budgetOverflow] = run([
      {
        ...baseInput,
        localReceiptMs: Number.MAX_SAFE_INTEGER,
        minClockOffsetMs: 0,
        maxClockOffsetMs: 1,
      },
      {
        ...baseInput,
        retryDateMs: Number.MAX_SAFE_INTEGER,
        localReceiptMs: -10,
        minClockOffsetMs: 0,
        maxClockOffsetMs: 0,
      },
      {
        ...baseInput,
        serverDateMs: Number.MIN_SAFE_INTEGER,
        retryDateMs: 10,
      },
      {
        ...baseInput,
        elapsedMs: Number.MAX_SAFE_INTEGER,
        backoffDelayMs: 0,
        perAttemptMs: 1,
        serverDateMs: 1_000,
        retryDateMs: 1_000,
        localReceiptMs: 1_000,
        minClockOffsetMs: 0,
        maxClockOffsetMs: 0,
      },
    ]).checks;

    for (const check of [receiptOverflow, waitOverflow, serverDeltaOverflow, budgetOverflow]) {
      expect(check).toMatchObject({
        status: 'unknown',
        reason: 'unsafe-arithmetic',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_AFTER_DATE_CLOCK_FIT_VERSION,
      });
    }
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
    expect(() =>
      assessRetryAfterDateClockFits({} as unknown as RetryAfterDateClockFitInput[]),
    ).toThrow('invalid normalized input');
  });
});
