import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  assessRetryAfterBudgets,
  RETRY_AFTER_BUDGET_VERSION,
  type RetryAfterBudgetCheck,
  type RetryAfterBudgetInput,
} from '../src/retry-after-budget.js';

interface CorpusCase {
  id: string;
  description: string;
  determinate: boolean;
  input: RetryAfterBudgetInput;
  expected: RetryAfterBudgetCheck;
}

interface Corpus {
  version: number;
  corpus: string;
  cases: CorpusCase[];
}

interface ScoreSummary {
  truePositives: number;
  falsePositives: number;
  misses: number;
  precision: number | null;
  recall: number | null;
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/retry-delay-fit-corpus-v1/corpus.json', import.meta.url),
);

const requiredIds = [
  'min-delay-dominates-fits',
  'backoff-dominates-fits',
  'delays-tie-fits',
  'exact-deadline-fit',
  'one-ms-short-exceeds',
  'backoff-dominates-exceeds',
  'attempts-exhausted',
  'missing-timing-evidence',
  'missing-deadline-evidence',
  'missing-source-evidence',
];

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

function labelKey(caseId: string, check: RetryAfterBudgetCheck): string {
  return JSON.stringify([caseId, check.status, check.reason ?? null, check.delaySource ?? null]);
}

function scoreExactLabels(expected: readonly string[], actual: readonly string[]): ScoreSummary {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(observation);
    if (index < 0) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function assertPerfectScore(summary: ScoreSummary, label: string): void {
  expect(summary.falsePositives, `${label}: spurious results`).toBe(0);
  expect(summary.misses, `${label}: missed positives`).toBe(0);
  expect(summary.precision, `${label}: precision`).toBe(1);
  expect(summary.recall, `${label}: recall`).toBe(1);
}

function verifyArithmeticIndependently(item: CorpusCase, actual: RetryAfterBudgetCheck): void {
  const { input } = item;
  expect(actual.evidenceLevel, item.id).toBe('static_tool');
  expect(actual.validatorVersion, item.id).toBe(RETRY_AFTER_BUDGET_VERSION);

  if (input.source) {
    expect(actual.source, `${item.id}: source attribution`).toEqual(input.source);
  } else {
    expect(actual.source, `${item.id}: absent source`).toBeUndefined();
  }

  if (!item.determinate) {
    expect(actual.status, item.id).toBe('unknown');
    expect(actual.reason, item.id).toBe('missing-evidence');
    return;
  }

  const attemptsUsed = input.attemptsUsed!;
  const totalAttempts = input.totalAttempts!;
  expect(actual.attemptsUsed, item.id).toBe(attemptsUsed);
  expect(actual.totalAttempts, item.id).toBe(totalAttempts);

  if (attemptsUsed >= totalAttempts) {
    expect(actual.status, item.id).toBe('exhausted');
    expect(actual.remainingAttempts, item.id).toBe(0);
    expect(actual.limitingSource, item.id).toBe('attempt-limit');
    expect(actual.reason, item.id).toBe('attempts-exhausted');
    return;
  }

  const elapsedMs = input.elapsedMs!;
  const backoffDelayMs = input.backoffDelayMs!;
  const minRetryDelayMs = input.minRetryDelayMs!;
  const perAttemptMs = input.perAttemptMs!;
  const deadlineMs = input.deadlineMs!;

  const expectedRemainingAttempts = totalAttempts - attemptsUsed;
  const expectedRequiredDelay =
    minRetryDelayMs >= backoffDelayMs ? minRetryDelayMs : backoffDelayMs;
  const expectedDelaySource =
    minRetryDelayMs > backoffDelayMs
      ? 'min-retry-delay'
      : backoffDelayMs > minRetryDelayMs
        ? 'backoff'
        : 'tied';
  const expectedStart = elapsedMs + expectedRequiredDelay;
  const expectedCompletion = expectedStart + perAttemptMs;

  expect(actual.remainingAttempts, item.id).toBe(expectedRemainingAttempts);
  expect(actual.requiredDelayMs, item.id).toBe(expectedRequiredDelay);
  expect(actual.delaySource, item.id).toBe(expectedDelaySource);
  expect(actual.nextAttemptStartMs, item.id).toBe(expectedStart);
  expect(actual.projectedCompletionMs, item.id).toBe(expectedCompletion);
  expect(actual.deadlineMs, item.id).toBe(deadlineMs);

  if (expectedCompletion > deadlineMs) {
    expect(actual.status, item.id).toBe('exceeds');
    expect(actual.remainingBudgetMs, item.id).toBe(0);
    expect(actual.excessMs, item.id).toBe(expectedCompletion - deadlineMs);
    expect(actual.limitingSource, item.id).toBe('deadline');
    expect(actual.reason, item.id).toBe('deadline-exceeded');
  } else {
    expect(actual.status, item.id).toBe('fits');
    expect(actual.remainingBudgetMs, item.id).toBe(deadlineMs - expectedCompletion);
    expect(actual.excessMs, item.id).toBe(0);
    expect(actual.limitingSource, item.id).toBe(
      expectedDelaySource === 'tied' ? 'backoff-and-min-delay' : expectedDelaySource,
    );
    expect(actual.reason, item.id).toBeUndefined();
  }
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.corpus).toBe('retry-delay-fit-corpus-v1');
  const ids = corpus.cases.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...requiredIds].sort());

  const sourceLocations = corpus.cases
    .map(({ input }) => input.source)
    .filter((source): source is NonNullable<typeof source> => source !== undefined)
    .map((source) => canonical(source));
  expect(new Set(sourceLocations).size).toBe(sourceLocations.length);

  return corpus;
}

describe('retry delay fit corpus v1', () => {
  it('replays fixtures through assessRetryAfterBudgets with exact matches and independent arithmetic checks', () => {
    const corpus = loadCorpus();
    const result = assessRetryAfterBudgets(corpus.cases.map(({ input }) => input));
    expect(result.validatorVersion).toBe(RETRY_AFTER_BUDGET_VERSION);
    expect(result.checks).toHaveLength(corpus.cases.length);

    const determinateExpected: string[] = [];
    const determinateActual: string[] = [];
    const unknownCases: string[] = [];

    for (let index = 0; index < corpus.cases.length; index++) {
      const item = corpus.cases[index]!;
      const actual = result.checks[index]!;

      expect(actual, `${item.id}: exact output match`).toEqual(item.expected);
      verifyArithmeticIndependently(item, actual);

      if (item.determinate) {
        determinateExpected.push(labelKey(item.id, item.expected));
        determinateActual.push(labelKey(item.id, actual));
      } else {
        unknownCases.push(item.id);
      }
    }

    const determinateScores = scoreExactLabels(determinateExpected, determinateActual);
    console.info('Retry delay fit corpus scores', {
      ...determinateScores,
      unknownCount: unknownCases.length,
      unknownCases,
    });

    assertPerfectScore(determinateScores, 'determinate cases');
    expect(determinateScores.truePositives).toBe(7);
    expect(unknownCases).toEqual([
      'missing-timing-evidence',
      'missing-deadline-evidence',
      'missing-source-evidence',
    ]);
  });

  it('fails the scoring gate when a positive result is missed or a spurious result is emitted', () => {
    const corpus = loadCorpus();
    const determinate = corpus.cases.filter(({ determinate: isDeterminate }) => isDeterminate);
    const expected = determinate.map((item) => labelKey(item.id, item.expected));

    const missedPositive = expected.slice(0, expected.length - 1);
    const missedScore = scoreExactLabels(expected, missedPositive);
    expect(missedScore.misses).toBe(1);
    expect(missedScore.falsePositives).toBe(0);
    expect(missedScore.recall).toBeCloseTo(6 / 7);
    expect(missedScore.precision).toBe(1);
    expect(() => assertPerfectScore(missedScore, 'missed positive')).toThrow();

    const spurious = [
      ...expected,
      labelKey('spurious-extra', {
        status: 'exceeds',
        reason: 'deadline-exceeded',
        delaySource: 'min-retry-delay',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_AFTER_BUDGET_VERSION,
      }),
    ];
    const spuriousScore = scoreExactLabels(expected, spurious);
    expect(spuriousScore.falsePositives).toBe(1);
    expect(spuriousScore.misses).toBe(0);
    expect(spuriousScore.precision).toBeCloseTo(7 / 8);
    expect(spuriousScore.recall).toBe(1);
    expect(() => assertPerfectScore(spuriousScore, 'spurious result')).toThrow();
  });
});
