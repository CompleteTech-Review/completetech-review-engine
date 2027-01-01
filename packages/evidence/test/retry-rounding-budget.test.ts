import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  assessRetryRoundingBudgets,
  RETRY_ROUNDING_BUDGET_VERSION,
  RETRY_ROUNDING_MAX_ATTEMPTS,
  RETRY_ROUNDING_MAX_POLICIES,
  RETRY_ROUNDING_MAX_TOTAL_ATTEMPTS,
  type RetryRoundingBudgetCheck,
  type RetryRoundingBudgetPolicy,
  type RetryRoundingExceedingAttempt,
  type RetrySource,
} from '../src/retry-rounding-budget.js';

interface DefectWitness {
  readonly policyId: string;
  readonly source: RetrySource;
  readonly firstExceedingAttemptNumber: number;
  readonly firstExceedingNominalCompletionMs: number;
  readonly firstExceedingScheduledCompletionMs: number;
  readonly firstExceedingExcessMs: number;
  readonly nominalTotalMs: number;
  readonly scheduledTotalMs: number;
  readonly roundingOverheadMs: number;
  readonly scheduledExcessMs: number;
  readonly evidenceLevel: 'static_tool';
}

interface CorpusCaseExpected {
  readonly status: 'fits' | 'exceeds-after-rounding' | 'already-exceeds' | 'unknown';
  readonly reason?: string;
  readonly nominalTotalMs?: number;
  readonly scheduledTotalMs?: number;
  readonly roundingOverheadMs?: number;
  readonly nominalExcessMs?: number;
  readonly scheduledExcessMs?: number;
  readonly remainingBudgetMs?: number;
  readonly firstExceedingAttempt?: RetryRoundingExceedingAttempt;
  readonly firstNominalExceedingAttempt?: number;
}

interface CorpusCase {
  readonly id: string;
  readonly description: string;
  readonly category: 'defect' | 'clean' | 'unknown';
  readonly input: RetryRoundingBudgetPolicy;
  readonly expected: CorpusCaseExpected;
  readonly witness?: DefectWitness;
}

interface Corpus {
  readonly version: number;
  readonly corpus: string;
  readonly cases: readonly CorpusCase[];
}

interface ScoreSummary {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly misses: number;
  readonly precision: number | null;
  readonly recall: number | null;
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/retry-rounding-budget-v1/corpus.json', import.meta.url),
);

const requiredCaseIds = [
  'repeated-sub-tick-overrun',
  'nominal-deadline-tie-broken-by-rounding',
  'mixed-zero-and-sub-tick-overrun',
  'large-safe-totals-rounding-overrun',
  'exact-multiples-fit',
  'zero-delays-fit',
  'exact-deadline-equality-after-rounding',
  'already-exceeds-before-rounding',
  'single-attempt-no-delays',
  'missing-timer-semantics',
  'undeclared-rounding-behavior',
  'inconsistent-attempt-count',
  'unsafe-arithmetic-overflow',
];

const source: RetrySource = {
  repository: 'checkout-service',
  revision: 'rev1',
  path: 'src/retry.ts',
  line: 20,
};

const basePolicy: RetryRoundingBudgetPolicy = {
  policyId: 'default-retry',
  source,
  totalAttempts: 3,
  attemptDurationsMs: [20, 20, 20],
  requestedDelaysMs: [1, 1],
  deadlineMs: 75,
  timer: {
    resolutionMs: 10,
    roundingBehavior: 'round-up',
  },
};

const run = (policies: unknown[]) =>
  assessRetryRoundingBudgets(policies as RetryRoundingBudgetPolicy[]);

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function toWitness(check: RetryRoundingBudgetCheck): DefectWitness | null {
  if (check.status !== 'exceeds-after-rounding' || !check.firstExceedingAttempt || !check.source) {
    return null;
  }
  return {
    policyId: check.policyId ?? '',
    source: check.source,
    firstExceedingAttemptNumber: check.firstExceedingAttempt.attemptNumber,
    firstExceedingNominalCompletionMs: check.firstExceedingAttempt.nominalCompletionMs,
    firstExceedingScheduledCompletionMs: check.firstExceedingAttempt.scheduledCompletionMs,
    firstExceedingExcessMs: check.firstExceedingAttempt.excessMs,
    nominalTotalMs: check.nominalTotalMs!,
    scheduledTotalMs: check.scheduledTotalMs!,
    roundingOverheadMs: check.roundingOverheadMs!,
    scheduledExcessMs: check.scheduledExcessMs!,
    evidenceLevel: check.evidenceLevel,
  };
}

function scoreExactWitnesses(
  expected: readonly DefectWitness[],
  actual: readonly DefectWitness[],
): ScoreSummary {
  const remaining = expected.map(canonical);
  let truePositives = 0;
  for (const item of actual.map(canonical)) {
    const index = remaining.indexOf(item);
    if (index < 0) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision:
      truePositives + falsePositives > 0 ? truePositives / (truePositives + falsePositives) : null,
    recall: truePositives + misses > 0 ? truePositives / (truePositives + misses) : null,
  };
}

function independentBigIntCheck(item: CorpusCase, actual: RetryRoundingBudgetCheck): void {
  expect(actual.evidenceLevel, item.id).toBe('static_tool');
  expect(actual.validatorVersion, item.id).toBe(RETRY_ROUNDING_BUDGET_VERSION);
  if (item.category === 'unknown') {
    expect(actual.status, item.id).toBe('unknown');
    expect(actual.reason, item.id).toBe(item.expected.reason);
    return;
  }

  const { input } = item;
  const res = BigInt(input.timer!.resolutionMs!);
  const deadline = BigInt(input.deadlineMs!);
  const durations = input.attemptDurationsMs!;
  const delays = input.requestedDelaysMs!;

  let nom = 0n;
  let sched = 0n;
  let firstNomOver: number | undefined;
  let firstSchedOver:
    | {
        attemptNumber: number;
        requestedDelayMs: number;
        scheduledDelayMs: number;
        nominalCompletionMs: number;
        scheduledCompletionMs: number;
        cumulativeRoundingOverheadMs: number;
        excessMs: number;
      }
    | undefined;

  for (let i = 0; i < durations.length; i++) {
    const reqDelay = i === 0 ? 0n : BigInt(delays[i - 1]!);
    const rem = reqDelay % res;
    const roundedDelay = rem === 0n ? reqDelay : reqDelay + (res - rem);
    const dur = BigInt(durations[i]!);
    nom += reqDelay + dur;
    sched += roundedDelay + dur;
    if (firstNomOver === undefined && nom > deadline) firstNomOver = i + 1;
    if (firstSchedOver === undefined && sched > deadline) {
      firstSchedOver = {
        attemptNumber: i + 1,
        requestedDelayMs: Number(reqDelay),
        scheduledDelayMs: Number(roundedDelay),
        nominalCompletionMs: Number(nom),
        scheduledCompletionMs: Number(sched),
        cumulativeRoundingOverheadMs: Number(sched - nom),
        excessMs: Number(sched - deadline),
      };
    }
  }

  expect(actual.nominalTotalMs, item.id).toBe(Number(nom));
  expect(actual.scheduledTotalMs, item.id).toBe(Number(sched));
  expect(actual.roundingOverheadMs, item.id).toBe(Number(sched - nom));

  if (nom > deadline) {
    expect(actual.status, item.id).toBe('already-exceeds');
    expect(actual.firstNominalExceedingAttempt, item.id).toBe(firstNomOver);
    expect(actual.firstExceedingAttempt, item.id).toBeUndefined();
  } else if (sched > deadline) {
    expect(actual.status, item.id).toBe('exceeds-after-rounding');
    expect(actual.firstExceedingAttempt, item.id).toEqual(firstSchedOver);
  } else {
    expect(actual.status, item.id).toBe('fits');
    expect(actual.remainingBudgetMs, item.id).toBe(Number(deadline - sched));
    expect(actual.firstExceedingAttempt, item.id).toBeUndefined();
  }
}

describe('retry rounding budget check', () => {
  it('rounds repeated sub-tick delays independently and identifies the first attempt that no longer fits', () => {
    const result = run([
      {
        ...basePolicy,
        totalAttempts: 5,
        attemptDurationsMs: [10, 10, 10, 10, 10],
        requestedDelaysMs: [1, 1, 1, 1],
        deadlineMs: 65,
        timer: { resolutionMs: 10, roundingBehavior: 'round-up' },
      },
    ]);

    expect(result.validatorVersion).toBe(RETRY_ROUNDING_BUDGET_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.checks[0]).toMatchObject({
      status: 'exceeds-after-rounding',
      policyId: 'default-retry',
      source,
      totalAttempts: 5,
      timerResolutionMs: 10,
      roundingBehavior: 'round-up',
      deadlineMs: 65,
      nominalTotalMs: 54,
      scheduledTotalMs: 90,
      roundingOverheadMs: 36,
      nominalExcessMs: 0,
      scheduledExcessMs: 25,
      remainingBudgetMs: 0,
      firstExceedingAttempt: {
        attemptNumber: 4,
        requestedDelayMs: 1,
        scheduledDelayMs: 10,
        nominalCompletionMs: 43,
        scheduledCompletionMs: 70,
        cumulativeRoundingOverheadMs: 27,
        excessMs: 5,
      },
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_ROUNDING_BUDGET_VERSION,
    });
    expect(result.checks[0]?.attempts).toHaveLength(5);
    expect(result.checks[0]?.attempts?.[2]).toMatchObject({
      attemptNumber: 3,
      requestedDelayMs: 1,
      scheduledDelayMs: 10,
      delayRoundingDeltaMs: 9,
      nominalCompletionMs: 32,
      scheduledCompletionMs: 50,
      cumulativeRoundingOverheadMs: 18,
      fitsNominally: true,
      fitsScheduled: true,
    });
    expect(result.checks[0]?.attempts?.[3]).toMatchObject({
      attemptNumber: 4,
      fitsNominally: true,
      fitsScheduled: false,
    });
  });

  it('keeps exact tick multiples and zero delays free of rounding overhead', () => {
    const [exactMultiples, zeroDelays, zeroDeadline, singleAttempt] = run([
      {
        ...basePolicy,
        totalAttempts: 3,
        attemptDurationsMs: [20, 25, 15],
        requestedDelaysMs: [10, 30],
        deadlineMs: 100,
        timer: { resolutionMs: 10, roundingBehavior: 'round-up' },
      },
      {
        ...basePolicy,
        totalAttempts: 3,
        attemptDurationsMs: [10, 20, 30],
        requestedDelaysMs: [0, 0],
        deadlineMs: 60,
        timer: { resolutionMs: 15, roundingBehavior: 'round-up' },
      },
      {
        ...basePolicy,
        totalAttempts: 2,
        attemptDurationsMs: [0, 0],
        requestedDelaysMs: [0],
        deadlineMs: 0,
        timer: { resolutionMs: 10, roundingBehavior: 'round-up' },
      },
      {
        ...basePolicy,
        totalAttempts: 1,
        attemptDurationsMs: [25],
        requestedDelaysMs: [],
        deadlineMs: 25,
        timer: { resolutionMs: 16, roundingBehavior: 'round-up' },
      },
    ]).checks;

    expect(exactMultiples).toMatchObject({
      status: 'fits',
      nominalTotalMs: 100,
      scheduledTotalMs: 100,
      roundingOverheadMs: 0,
      remainingBudgetMs: 0,
    });
    expect(zeroDelays).toMatchObject({
      status: 'fits',
      nominalTotalMs: 60,
      scheduledTotalMs: 60,
      roundingOverheadMs: 0,
      remainingBudgetMs: 0,
    });
    expect(zeroDeadline).toMatchObject({
      status: 'fits',
      nominalTotalMs: 0,
      scheduledTotalMs: 0,
      roundingOverheadMs: 0,
      remainingBudgetMs: 0,
    });
    expect(singleAttempt).toMatchObject({
      status: 'fits',
      nominalTotalMs: 25,
      scheduledTotalMs: 25,
      roundingOverheadMs: 0,
      remainingBudgetMs: 0,
    });
  });

  it('treats exact scheduled deadline equality as fitting and exact nominal equality with rounding as exceeding', () => {
    const [exactAfterRounding, nominalTieBroken] = run([
      {
        ...basePolicy,
        attemptDurationsMs: [20, 20, 20],
        requestedDelaysMs: [1, 1],
        deadlineMs: 80,
      },
      {
        ...basePolicy,
        attemptDurationsMs: [20, 20, 20],
        requestedDelaysMs: [1, 1],
        deadlineMs: 62,
      },
    ]).checks;

    expect(exactAfterRounding).toMatchObject({
      status: 'fits',
      nominalTotalMs: 62,
      scheduledTotalMs: 80,
      roundingOverheadMs: 18,
      remainingBudgetMs: 0,
      scheduledExcessMs: 0,
    });
    expect(exactAfterRounding?.firstExceedingAttempt).toBeUndefined();

    expect(nominalTieBroken).toMatchObject({
      status: 'exceeds-after-rounding',
      nominalTotalMs: 62,
      scheduledTotalMs: 80,
      roundingOverheadMs: 18,
      nominalExcessMs: 0,
      scheduledExcessMs: 18,
      firstExceedingAttempt: {
        attemptNumber: 3,
        requestedDelayMs: 1,
        scheduledDelayMs: 10,
        nominalCompletionMs: 62,
        scheduledCompletionMs: 80,
        cumulativeRoundingOverheadMs: 18,
        excessMs: 18,
      },
    });
  });

  it('distinguishes deadlines already exceeded before rounding from rounding-caused overruns', () => {
    const [laterAttemptNominalOver, attemptOneNominalOver] = run([
      {
        ...basePolicy,
        totalAttempts: 3,
        attemptDurationsMs: [40, 50, 50],
        requestedDelaysMs: [1, 1],
        deadlineMs: 95,
        timer: { resolutionMs: 10, roundingBehavior: 'round-up' },
      },
      {
        ...basePolicy,
        totalAttempts: 2,
        attemptDurationsMs: [60, 10],
        requestedDelaysMs: [1],
        deadlineMs: 50,
        timer: { resolutionMs: 10, roundingBehavior: 'round-up' },
      },
    ]).checks;

    expect(laterAttemptNominalOver).toMatchObject({
      status: 'already-exceeds',
      nominalTotalMs: 142,
      scheduledTotalMs: 160,
      roundingOverheadMs: 18,
      nominalExcessMs: 47,
      scheduledExcessMs: 65,
      remainingBudgetMs: 0,
      firstNominalExceedingAttempt: 3,
    });
    expect(laterAttemptNominalOver?.firstExceedingAttempt).toBeUndefined();

    expect(attemptOneNominalOver).toMatchObject({
      status: 'already-exceeds',
      nominalTotalMs: 71,
      scheduledTotalMs: 80,
      roundingOverheadMs: 9,
      nominalExcessMs: 21,
      scheduledExcessMs: 30,
      firstNominalExceedingAttempt: 1,
    });
    expect(attemptOneNominalOver?.firstExceedingAttempt).toBeUndefined();
  });

  it('handles large safe totals accurately, supports the attempt bound, and marks integer overflow unknown', () => {
    const nearMaxDelay = Number.MAX_SAFE_INTEGER - 10; // 9007199254740981 -> rounds to 9007199254740990
    const maxAttemptCount = RETRY_ROUNDING_MAX_ATTEMPTS;
    const [nearMaxSafe, thousandAttempts, roundingOverflow, sumOverflow] = run([
      {
        ...basePolicy,
        totalAttempts: 2,
        attemptDurationsMs: [0, 0],
        requestedDelaysMs: [nearMaxDelay],
        deadlineMs: nearMaxDelay + 5,
        timer: { resolutionMs: 10, roundingBehavior: 'round-up' },
      },
      {
        ...basePolicy,
        totalAttempts: maxAttemptCount,
        attemptDurationsMs: Array(maxAttemptCount).fill(1),
        requestedDelaysMs: Array(maxAttemptCount - 1).fill(1),
        deadlineMs: 2_000,
        timer: { resolutionMs: 10, roundingBehavior: 'round-up' },
      },
      {
        ...basePolicy,
        totalAttempts: 2,
        attemptDurationsMs: [0, 0],
        requestedDelaysMs: [Number.MAX_SAFE_INTEGER],
        deadlineMs: Number.MAX_SAFE_INTEGER,
        timer: { resolutionMs: 10, roundingBehavior: 'round-up' },
      },
      {
        ...basePolicy,
        totalAttempts: 2,
        attemptDurationsMs: [Number.MAX_SAFE_INTEGER - 5, 10],
        requestedDelaysMs: [1],
        deadlineMs: Number.MAX_SAFE_INTEGER,
        timer: { resolutionMs: 10, roundingBehavior: 'round-up' },
      },
    ]).checks;

    expect(nearMaxSafe).toMatchObject({
      status: 'exceeds-after-rounding',
      nominalTotalMs: 9007199254740981,
      scheduledTotalMs: 9007199254740990,
      roundingOverheadMs: 9,
      scheduledExcessMs: 4,
      firstExceedingAttempt: {
        attemptNumber: 2,
        requestedDelayMs: 9007199254740981,
        scheduledDelayMs: 9007199254740990,
        nominalCompletionMs: 9007199254740981,
        scheduledCompletionMs: 9007199254740990,
        cumulativeRoundingOverheadMs: 9,
        excessMs: 4,
      },
    });

    // 1000 * 1ms attempts + 999 * 1ms nominal delays = 1999ms <= 2000ms
    // 1000 * 1ms attempts + 999 * 10ms rounded delays = 10990ms > 2000ms
    // Attempt k completes at k + 10*(k-1) = 11k - 10. For k=182: 1992 <= 2000; k=183: 2003 > 2000.
    expect(thousandAttempts).toMatchObject({
      status: 'exceeds-after-rounding',
      nominalTotalMs: 1_999,
      scheduledTotalMs: 10_990,
      roundingOverheadMs: 8_991,
      scheduledExcessMs: 8_990,
      firstExceedingAttempt: {
        attemptNumber: 183,
        nominalCompletionMs: 365,
        scheduledCompletionMs: 2_003,
        cumulativeRoundingOverheadMs: 1_638,
        excessMs: 3,
      },
    });

    expect(roundingOverflow).toMatchObject({
      status: 'unknown',
      reason: 'unsafe-arithmetic',
    });
    expect(sumOverflow).toMatchObject({
      status: 'unknown',
      reason: 'unsafe-arithmetic',
    });
  });

  it('reports missing timer semantics, missing evidence, and inconsistent counts as unknown', () => {
    const missingTimerCases = [
      { ...basePolicy, timer: undefined },
      { ...basePolicy, timer: { resolutionMs: 10 } },
      { ...basePolicy, timer: { roundingBehavior: 'round-up' } },
      { ...basePolicy, timer: { resolutionMs: 10, roundingBehavior: 'unknown' } },
      { ...basePolicy, timer: { resolutionMs: 0, roundingBehavior: 'round-up' } },
      { ...basePolicy, timer: { resolutionMs: -10, roundingBehavior: 'round-up' } },
      { ...basePolicy, timer: { resolutionMs: 15.625, roundingBehavior: 'round-up' } },
      {
        ...basePolicy,
        totalAttempts: 1,
        attemptDurationsMs: [10],
        requestedDelaysMs: [],
        timer: undefined,
      },
    ];
    for (const candidate of missingTimerCases) {
      expect(run([candidate]).checks[0]).toMatchObject({
        status: 'unknown',
        reason: 'missing-timer-semantics',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_ROUNDING_BUDGET_VERSION,
      });
    }

    const missingEvidenceCases = [
      { ...basePolicy, source: undefined },
      { ...basePolicy, totalAttempts: undefined },
      { ...basePolicy, totalAttempts: 0 },
      { ...basePolicy, attemptDurationsMs: undefined },
      { ...basePolicy, attemptDurationsMs: [10, -1, 10] },
      { ...basePolicy, attemptDurationsMs: [10, 1.5, 10] },
      { ...basePolicy, requestedDelaysMs: undefined },
      { ...basePolicy, requestedDelaysMs: [1, -1] },
      { ...basePolicy, deadlineMs: undefined },
      { ...basePolicy, deadlineMs: -5 },
    ];
    for (const candidate of missingEvidenceCases) {
      expect(run([candidate]).checks[0]).toMatchObject({
        status: 'unknown',
        reason: 'missing-evidence',
      });
    }

    const inconsistentCases = [
      { ...basePolicy, totalAttempts: 3, attemptDurationsMs: [10, 10], requestedDelaysMs: [1, 1] },
      { ...basePolicy, totalAttempts: 3, attemptDurationsMs: [10, 10, 10], requestedDelaysMs: [1] },
      { ...basePolicy, totalAttempts: 1, attemptDurationsMs: [10], requestedDelaysMs: [1] },
    ];
    for (const candidate of inconsistentCases) {
      expect(run([candidate]).checks[0]).toMatchObject({
        status: 'unknown',
        reason: 'inconsistent-attempt-count',
      });
    }
  });

  it('enforces comparison bounds, rejects malformed normalized input, and does not mutate caller objects', () => {
    const mutableSource = { ...source };
    const mutableDurations = [20, 20, 20];
    const mutableDelays = [1, 1];
    const mutableTimer = { resolutionMs: 10, roundingBehavior: 'round-up' as const };
    const policyCopy: RetryRoundingBudgetPolicy = {
      policyId: 'immutability-check',
      source: mutableSource,
      totalAttempts: 3,
      attemptDurationsMs: mutableDurations,
      requestedDelaysMs: mutableDelays,
      deadlineMs: 75,
      timer: mutableTimer,
    };

    const result = assessRetryRoundingBudgets([policyCopy]);
    mutableSource.path = 'src/mutated.ts';
    mutableDurations[0] = 999;
    mutableDelays[0] = 999;
    expect(result.checks[0]?.source?.path).toBe('src/retry.ts');
    expect(result.checks[0]?.nominalTotalMs).toBe(62);

    const sparsePolicies = new Array(2);
    sparsePolicies[0] = basePolicy;
    const sparseDurations = new Array(3);
    sparseDurations[0] = 10;

    expect(() => assessRetryRoundingBudgets({} as unknown as RetryRoundingBudgetPolicy[])).toThrow(
      'invalid normalized input',
    );
    expect(() => run(Array(RETRY_ROUNDING_MAX_POLICIES + 1).fill(basePolicy))).toThrow(
      'invalid normalized input',
    );
    expect(() => run(sparsePolicies)).toThrow('invalid normalized input');
    expect(() => run([null])).toThrow('invalid normalized input');
    expect(() => run([[basePolicy]])).toThrow('invalid normalized input');
    expect(() => run([{ ...basePolicy, policyId: 'bad id with spaces' }])).toThrow(
      'invalid normalized input',
    );
    expect(() => run([{ ...basePolicy, source: { ...source, path: '../escape.ts' } }])).toThrow(
      'invalid normalized input',
    );
    expect(() => run([{ ...basePolicy, source: { ...source, path: '/abs/path.ts' } }])).toThrow(
      'invalid normalized input',
    );
    expect(() => run([{ ...basePolicy, source: { ...source, line: 0 } }])).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      run([{ ...basePolicy, attemptDurationsMs: Array(RETRY_ROUNDING_MAX_ATTEMPTS + 1).fill(1) }]),
    ).toThrow('invalid normalized input');
    expect(() =>
      run(
        Array(Math.floor(RETRY_ROUNDING_MAX_TOTAL_ATTEMPTS / RETRY_ROUNDING_MAX_ATTEMPTS) + 1).fill(
          {
            ...basePolicy,
            totalAttempts: RETRY_ROUNDING_MAX_ATTEMPTS,
            attemptDurationsMs: Array(RETRY_ROUNDING_MAX_ATTEMPTS).fill(1),
            requestedDelaysMs: Array(RETRY_ROUNDING_MAX_ATTEMPTS - 1).fill(0),
          },
        ),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      run([{ ...basePolicy, requestedDelaysMs: Array(RETRY_ROUNDING_MAX_ATTEMPTS + 1).fill(1) }]),
    ).toThrow('invalid normalized input');
    expect(() => run([{ ...basePolicy, attemptDurationsMs: sparseDurations }])).toThrow(
      'invalid normalized input',
    );
    expect(() => run([{ ...basePolicy, timer: null }])).toThrow('invalid normalized input');
    expect(() =>
      run([{ ...basePolicy, timer: { resolutionMs: 10, roundingBehavior: 'floor' } }]),
    ).toThrow('invalid normalized input');
  });

  it('replays the local evaluation corpus with exact-witness precision/recall and separate unknowns', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
    expect(corpus.version).toBe(1);
    expect(corpus.corpus).toBe('retry-rounding-budget-v1');

    const ids = corpus.cases.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual([...requiredCaseIds].sort());

    const uniqueSources = corpus.cases
      .map(({ input }) => input.source)
      .filter((item): item is RetrySource => item !== undefined)
      .map(canonical);
    expect(new Set(uniqueSources).size).toBe(uniqueSources.length);

    const inputs = corpus.cases.map(({ input }) => input);
    const snapshotBefore = JSON.stringify(inputs);
    const result = assessRetryRoundingBudgets(inputs);
    expect(JSON.stringify(inputs)).toBe(snapshotBefore);
    expect(result.checks).toHaveLength(corpus.cases.length);

    const expectedWitnesses: DefectWitness[] = [];
    const actualWitnesses: DefectWitness[] = [];
    const unknownReasons: Record<string, number> = {};
    let cleanCount = 0;

    for (let i = 0; i < corpus.cases.length; i++) {
      const item = corpus.cases[i]!;
      const actual = result.checks[i]!;

      expect(actual, `${item.id}: expected fields`).toMatchObject(item.expected);
      independentBigIntCheck(item, actual);

      const actualWitness = toWitness(actual);
      if (actualWitness) actualWitnesses.push(actualWitness);

      if (item.category === 'defect') {
        expect(item.witness, `${item.id}: defect must declare an exact witness`).toBeDefined();
        expectedWitnesses.push(item.witness!);
      } else if (item.category === 'clean') {
        expect(
          item.witness,
          `${item.id}: clean case must not declare a defect witness`,
        ).toBeUndefined();
        expect(actualWitness, `${item.id}: clean case must not emit a defect witness`).toBeNull();
        cleanCount++;
      } else {
        expect(
          item.witness,
          `${item.id}: unknown case must not declare a defect witness`,
        ).toBeUndefined();
        expect(actual.status, `${item.id}: unknown status`).toBe('unknown');
        const reason = actual.reason ?? 'unlabeled';
        unknownReasons[reason] = (unknownReasons[reason] ?? 0) + 1;
      }
    }

    const score = scoreExactWitnesses(expectedWitnesses, actualWitnesses);
    expect(cleanCount).toBe(5);
    expect(unknownReasons).toEqual({
      'missing-timer-semantics': 2,
      'inconsistent-attempt-count': 1,
      'unsafe-arithmetic': 1,
    });
    expect(score).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    // Reversing policy order yields identical per-policy results and scores.
    const reversed = assessRetryRoundingBudgets([...inputs].reverse());
    const reversedChecksById = new Map(reversed.checks.map((check) => [check.policyId, check]));
    for (let i = 0; i < corpus.cases.length; i++) {
      const policyId = corpus.cases[i]!.input.policyId;
      expect(reversedChecksById.get(policyId)).toEqual(result.checks[i]);
    }
    const reversedWitnesses = reversed.checks
      .map(toWitness)
      .filter((item): item is DefectWitness => item !== null);
    expect(scoreExactWitnesses(expectedWitnesses, reversedWitnesses)).toEqual(score);

    // Negative controls on exact-witness scoring: mutating a witness field drops precision & recall.
    const wrongAttemptWitness: DefectWitness[] = expectedWitnesses.map((witness, index) =>
      index === 0
        ? { ...witness, firstExceedingAttemptNumber: witness.firstExceedingAttemptNumber + 1 }
        : witness,
    );
    expect(scoreExactWitnesses(expectedWitnesses, wrongAttemptWitness)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 1,
      precision: 0.75,
      recall: 0.75,
    });

    const wrongSourceLineWitness: DefectWitness[] = expectedWitnesses.map((witness, index) =>
      index === 0
        ? { ...witness, source: { ...witness.source, line: witness.source.line + 1 } }
        : witness,
    );
    expect(scoreExactWitnesses(expectedWitnesses, wrongSourceLineWitness)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 1,
      precision: 0.75,
      recall: 0.75,
    });

    expect(scoreExactWitnesses(expectedWitnesses, expectedWitnesses.slice(1))).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 1,
      precision: 1,
      recall: 0.75,
    });

    expect(
      scoreExactWitnesses(expectedWitnesses, [
        ...expectedWitnesses,
        { ...expectedWitnesses[0]!, policyId: 'spurious-overrun' },
      ]),
    ).toEqual({
      truePositives: 4,
      falsePositives: 1,
      misses: 0,
      precision: 0.8,
      recall: 1,
    });

    console.info('Retry rounding budget corpus scores', {
      ...score,
      cleanCount,
      unknownCount: Object.values(unknownReasons).reduce((sum, count) => sum + count, 0),
      unknownReasons,
    });
  });
});
