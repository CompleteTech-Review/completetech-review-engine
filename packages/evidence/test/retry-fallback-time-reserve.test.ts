import { describe, expect, it } from 'vitest';
import {
  assessRetryFallbackTimeReserves,
  RETRY_FALLBACK_TIME_RESERVE_VERSION,
  type RetryFallbackTimeReservePolicy,
} from '../src/retry-fallback-time-reserve.js';

const source = { repository: 'repo', revision: 'abc123', path: 'src/retry.ts', line: 12 };
const fallbackSource = { repository: 'repo', revision: 'abc123', path: 'src/fallback.ts', line: 8 };

const basePolicy: RetryFallbackTimeReservePolicy = {
  source,
  totalAttempts: 3,
  perAttemptMs: 20,
  retryDelayBoundsMs: [{ max: 5 }, { max: 7 }],
  deadlineMs: 100,
  fallback: {
    source: fallbackSource,
    mode: 'mandatory',
    maxDurationMs: 28,
  },
};

const run = (policies: unknown[]) =>
  assessRetryFallbackTimeReserves(policies as RetryFallbackTimeReservePolicy[]);

describe('retry fallback time reserves', () => {
  it('accepts an exact fit when primary plus mandatory fallback equals the deadline', () => {
    // Primary: 20 + 5 + 20 + 7 + 20 = 72; fallback: 28; total: 100 === deadline 100
    const result = run([basePolicy]);
    expect(result.validatorVersion).toBe(RETRY_FALLBACK_TIME_RESERVE_VERSION);
    expect(result.checks[0]).toMatchObject({
      status: 'fits',
      source,
      fallbackSource,
      fallbackMode: 'mandatory',
      primaryWorstCaseMs: 72,
      fallbackReserveMs: 28,
      totalWorstCaseMs: 100,
      deadlineMs: 100,
      primaryExcessMs: 0,
      excessMs: 0,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_FALLBACK_TIME_RESERVE_VERSION,
    });
    expect(result.checks[0]?.firstReserveBreach).toBeUndefined();
  });

  it('flags one unit over when primary fits but leaves too little time for fallback', () => {
    // Primary: 72 <= 99; reserve: 28; primaryBudget: 71; total: 100 > 99 (excess 1)
    // Attempt 1: 20 <= 71; Attempt 2: 45 <= 71; Attempt 3: 45 + 7 + 20 = 72 > 71 (deficit 1)
    const [check] = run([{ ...basePolicy, deadlineMs: 99 }]).checks;
    expect(check).toMatchObject({
      status: 'reserve-exceeds',
      primaryWorstCaseMs: 72,
      fallbackReserveMs: 28,
      totalWorstCaseMs: 100,
      deadlineMs: 99,
      primaryExcessMs: 0,
      excessMs: 1,
      firstReserveBreach: {
        attempt: 3,
        additionalAttempt: true,
        precedingDelayMs: 7,
        cumulativeMs: 72,
        primaryBudgetMs: 71,
        deficitMs: 1,
      },
      evidenceLevel: 'static_tool',
    });
  });

  it('identifies the first additional attempt consuming the reserve including preceding delay', () => {
    // 4 attempts of 20ms, delays [5, 10, 15] -> cumulative: 20, 45, 75, 110
    // deadline 115, fallback 50 -> primary fits (110 <= 115), primaryBudget = 65
    // Attempt 3 (delay 10 + attempt 20) reaches 75 > 65 -> first breach is attempt 3, deficit 10
    // Total excess over full schedule is (110 + 50) - 115 = 45
    const [check] = run([
      {
        source,
        totalAttempts: 4,
        perAttemptMs: 20,
        retryDelayBoundsMs: [{ max: 5 }, { max: 10 }, { max: 15 }],
        deadlineMs: 115,
        fallback: { mode: 'mandatory', maxDurationMs: 50 },
      },
    ]).checks;
    expect(check).toMatchObject({
      status: 'reserve-exceeds',
      primaryWorstCaseMs: 110,
      fallbackReserveMs: 50,
      totalWorstCaseMs: 160,
      deadlineMs: 115,
      primaryExcessMs: 0,
      excessMs: 45,
      firstReserveBreach: {
        attempt: 3,
        additionalAttempt: true,
        precedingDelayMs: 10,
        cumulativeMs: 75,
        primaryBudgetMs: 65,
        deficitMs: 10,
      },
      evidenceLevel: 'static_tool',
    });
  });

  it('distinguishes an already over-budget primary path from a reserve shortfall', () => {
    // Primary: 72 > 70 (already over budget by 2); total: 72 + 28 = 100 (excess 30)
    const [check] = run([{ ...basePolicy, deadlineMs: 70 }]).checks;
    expect(check).toMatchObject({
      status: 'primary-exceeds',
      primaryWorstCaseMs: 72,
      fallbackReserveMs: 28,
      totalWorstCaseMs: 100,
      deadlineMs: 70,
      primaryExcessMs: 2,
      excessMs: 30,
      evidenceLevel: 'static_tool',
    });
    expect(check?.firstReserveBreach).toBeUndefined();
  });

  it('handles zero retries for exact fit and reserve breach on the initial attempt', () => {
    const [fit, breach] = run([
      {
        source,
        totalAttempts: 1,
        perAttemptMs: 20,
        retryDelayBoundsMs: [],
        deadlineMs: 35,
        fallback: { mode: 'mandatory', maxDurationMs: 15 },
      },
      {
        source,
        totalAttempts: 1,
        perAttemptMs: 20,
        retryDelayBoundsMs: [],
        deadlineMs: 34,
        fallback: { mode: 'mandatory', maxDurationMs: 15 },
      },
    ]).checks;
    expect(fit).toMatchObject({
      status: 'fits',
      primaryWorstCaseMs: 20,
      fallbackReserveMs: 15,
      totalWorstCaseMs: 35,
      excessMs: 0,
    });
    expect(breach).toMatchObject({
      status: 'reserve-exceeds',
      primaryWorstCaseMs: 20,
      fallbackReserveMs: 15,
      totalWorstCaseMs: 35,
      deadlineMs: 34,
      excessMs: 1,
      firstReserveBreach: {
        attempt: 1,
        additionalAttempt: false,
        precedingDelayMs: 0,
        cumulativeMs: 20,
        primaryBudgetMs: 19,
        deficitMs: 1,
      },
    });
  });

  it('uses capped delay bounds for every retry in a capped schedule', () => {
    // 4 attempts of 10ms, capped delays [6, 6, 6] -> primary 58; fallback 22 -> total 80
    const [fit, over] = run([
      {
        source,
        totalAttempts: 4,
        perAttemptMs: 10,
        retryDelayBoundsMs: [{ max: 6 }, { max: 6 }, { max: 6 }],
        deadlineMs: 80,
        fallback: { mode: 'mandatory', maxDurationMs: 22 },
      },
      {
        source,
        totalAttempts: 4,
        perAttemptMs: 10,
        retryDelayBoundsMs: [{ max: 6 }, { max: 6 }, { max: 6 }],
        deadlineMs: 79,
        fallback: { mode: 'mandatory', maxDurationMs: 22 },
      },
    ]).checks;
    expect(fit).toMatchObject({ status: 'fits', primaryWorstCaseMs: 58, totalWorstCaseMs: 80 });
    expect(over).toMatchObject({
      status: 'reserve-exceeds',
      primaryWorstCaseMs: 58,
      totalWorstCaseMs: 80,
      excessMs: 1,
      firstReserveBreach: {
        attempt: 4,
        additionalAttempt: true,
        precedingDelayMs: 6,
        cumulativeMs: 58,
        primaryBudgetMs: 57,
        deficitMs: 1,
      },
    });
  });

  it('reserves zero time when fallback is skipped by explicit terminal policy', () => {
    // Primary 72 fits within 75 even though a hypothetical duration is 28; fallback is skipped
    const [fit, primaryOver] = run([
      {
        ...basePolicy,
        deadlineMs: 75,
        fallback: { mode: 'skipped' },
      },
      {
        ...basePolicy,
        deadlineMs: 71,
        fallback: { mode: 'skipped', maxDurationMs: 28 },
      },
    ]).checks;
    expect(fit).toMatchObject({
      status: 'fits',
      fallbackMode: 'skipped',
      primaryWorstCaseMs: 72,
      fallbackReserveMs: 0,
      totalWorstCaseMs: 72,
      deadlineMs: 75,
      excessMs: 0,
      evidenceLevel: 'static_tool',
    });
    expect(primaryOver).toMatchObject({
      status: 'primary-exceeds',
      fallbackMode: 'skipped',
      primaryWorstCaseMs: 72,
      fallbackReserveMs: 0,
      totalWorstCaseMs: 72,
      primaryExcessMs: 1,
      excessMs: 1,
      evidenceLevel: 'static_tool',
    });
  });

  it('reports unknown for missing bounds, missing fallback policy, or inconsistent attempt count', () => {
    const missingCases: unknown[] = [
      { ...basePolicy, perAttemptMs: undefined },
      { ...basePolicy, deadlineMs: undefined },
      { ...basePolicy, retryDelayBoundsMs: [{ max: 5 }] },
      { ...basePolicy, fallback: undefined },
      { ...basePolicy, fallback: { mode: undefined, maxDurationMs: 28 } },
      { ...basePolicy, fallback: { mode: 'mandatory' } },
      { ...basePolicy, fallback: { mode: 'mandatory', maxDurationMs: -1 } },
    ];
    for (const input of missingCases) {
      const [check] = run([input]).checks;
      expect(check?.status).toBe('unknown');
      expect(check?.evidenceLevel).toBe('static_tool');
    }
    const [inconsistent] = run([{ ...basePolicy, retryDelayBoundsMs: [{ max: 5 }] }]).checks;
    expect(inconsistent?.reason).toBe('inconsistent-attempt-count');
  });

  it('omits static_tool evidenceLevel when source provenance is missing', () => {
    const [check] = run([{ ...basePolicy, source: undefined }]).checks;
    expect(check?.status).toBe('unknown');
    expect(check?.reason).toBe('missing-evidence');
    expect(check?.evidenceLevel).toBeUndefined();
  });

  it('reports unsafe-arithmetic on primary or reserve addition overflow', () => {
    const [primaryOverflow, reserveOverflow] = run([
      {
        source,
        totalAttempts: 2,
        perAttemptMs: Number.MAX_SAFE_INTEGER,
        retryDelayBoundsMs: [{ max: 1 }],
        deadlineMs: Number.MAX_SAFE_INTEGER,
        fallback: { mode: 'mandatory', maxDurationMs: 1 },
      },
      {
        source,
        totalAttempts: 1,
        perAttemptMs: Number.MAX_SAFE_INTEGER,
        retryDelayBoundsMs: [],
        deadlineMs: Number.MAX_SAFE_INTEGER,
        fallback: { mode: 'mandatory', maxDurationMs: 1 },
      },
    ]).checks;
    expect(primaryOverflow).toMatchObject({ status: 'unknown', reason: 'unsafe-arithmetic' });
    expect(reserveOverflow).toMatchObject({ status: 'unknown', reason: 'unsafe-arithmetic' });
  });

  it('rejects malformed or unbounded inputs and returns deterministic output', () => {
    expect(() => run(Array(1001).fill(basePolicy))).toThrow('invalid normalized input');
    expect(() => run([{ ...basePolicy, fallback: 'bad' }])).toThrow('invalid normalized input');
    expect(() => run([{ ...basePolicy, fallback: { mode: 'maybe', maxDurationMs: 1 } }])).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      run([{ ...basePolicy, fallback: { mode: 'mandatory', source: { path: '../x' } } }]),
    ).toThrow('invalid normalized input');
    expect(() => run([{ ...basePolicy, source: { ...source, path: '../escape.ts' } }])).toThrow(
      'invalid normalized input',
    );

    const first = run([basePolicy, { ...basePolicy, deadlineMs: 99 }]);
    const second = run([basePolicy, { ...basePolicy, deadlineMs: 99 }]);
    expect(first).toEqual(second);
  });
});
