import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  assessRetryBackoffJitterEnvelopes,
  RETRY_BACKOFF_JITTER_ENVELOPE_VERSION,
  type RetryBackoffJitterEnvelopeCheck,
  type RetryBackoffJitterEnvelopePolicy,
} from '../src/retry-backoff-jitter-envelope.js';

interface Case {
  id: string;
  determinate: boolean;
  input: RetryBackoffJitterEnvelopePolicy;
  expected: Record<string, unknown>;
}

interface Corpus {
  version: number;
  corpus: string;
  cases: Case[];
}

interface Label {
  id: string;
  source: string;
  status: string;
  earliestAffectedAttempt: number | null;
}

interface Score {
  truePositives: number;
  falsePositives: number;
  misses: number;
  precision: number | null;
  recall: number | null;
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/jitter-completion-corpus-v1/corpus.json', import.meta.url),
);

function label(id: string, source: unknown, check: RetryBackoffJitterEnvelopeCheck): Label {
  return {
    id,
    source: JSON.stringify(source ?? null),
    status: check.status,
    earliestAffectedAttempt: check.earliestAffectedAttempt ?? null,
  };
}

function score(expected: readonly Label[], actual: readonly Label[]): Score {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex(
      (candidate) => JSON.stringify(candidate) === JSON.stringify(observation),
    );
    if (index === -1) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

/** Enumerate every integer delay choice, independently of the envelope recurrence. */
function enumerate(policy: RetryBackoffJitterEnvelopePolicy): Omit<Label, 'id' | 'source'> {
  const completions: number[][] = [];
  const delays = policy.retryDelayBoundsMs!;
  const visit = (delayIndex: number, elapsed: number, attemptEnds: number[]) => {
    const attemptEnd = elapsed + policy.perAttemptMs!;
    const nextEnds = [...attemptEnds, attemptEnd];
    if (delayIndex === delays.length) {
      completions.push(nextEnds);
      return;
    }
    const bounds = delays[delayIndex]!;
    for (let delay = bounds.min!; delay <= bounds.max!; delay++) {
      visit(delayIndex + 1, attemptEnd + delay, nextEnds);
    }
  };
  visit(0, 0, []);

  const totals = completions.map((ends) => ends[ends.length - 1]!);
  const shortestCaseMs = Math.min(...totals);
  const longestCaseMs = Math.max(...totals);
  const longestSchedule = completions.find((ends) => ends.at(-1) === longestCaseMs)!;
  const earliestAffectedAttempt =
    longestSchedule.findIndex((completion) => completion > policy.deadlineMs!) + 1 || null;
  const status =
    shortestCaseMs > policy.deadlineMs!
      ? 'none-fit'
      : longestCaseMs > policy.deadlineMs!
        ? 'some-fit'
        : 'all-fit';
  return { status, earliestAffectedAttempt };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.corpus).toBe('jitter-completion-corpus-v1');
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('retry jitter completion corpus v1', () => {
  it('replays hand labels against exhaustive bounded integer schedules', () => {
    const corpus = loadCorpus();
    const result = assessRetryBackoffJitterEnvelopes(corpus.cases.map(({ input }) => input));
    expect(result.validatorVersion).toBe(RETRY_BACKOFF_JITTER_ENVELOPE_VERSION);
    expect(result.checks).toHaveLength(corpus.cases.length);

    const expectedLabels: Label[] = [];
    const actualLabels: Label[] = [];
    const enumeratedLabels: Label[] = [];
    const unknownCases: string[] = [];

    corpus.cases.forEach((item, index) => {
      const actual = result.checks[index]!;
      expect(actual, `${item.id}: fixture result`).toMatchObject(item.expected);
      expect(actual.evidenceLevel).toBe('static_tool');
      expect(actual.validatorVersion).toBe(RETRY_BACKOFF_JITTER_ENVELOPE_VERSION);
      expect(actual.source).toEqual(item.input.source);

      const expectedCheck = item.expected as unknown as RetryBackoffJitterEnvelopeCheck;
      const expectedLabel = label(item.id, item.input.source, expectedCheck);
      const actualLabel = label(item.id, item.input.source, actual);
      if (item.determinate) {
        const oracle = enumerate(item.input);
        expect(actual.shortestCaseMs).toBeGreaterThanOrEqual(0);
        expect(actual.longestCaseMs).toBeGreaterThanOrEqual(actual.shortestCaseMs!);
        expect(actual.status).toBe(oracle.status);
        expect(actual.earliestAffectedAttempt).toBe(oracle.earliestAffectedAttempt);
        expectedLabels.push(expectedLabel);
        actualLabels.push(actualLabel);
        enumeratedLabels.push({ ...actualLabel, ...oracle });
      } else {
        expect(actual.status).toBe('unknown');
        expect(actual.reason).toBe(item.expected.reason);
        unknownCases.push(item.id);
      }
    });

    const oracleScore = score(expectedLabels, enumeratedLabels);
    const resultScore = score(expectedLabels, actualLabels);
    console.info('Retry jitter completion corpus local scores', {
      precision: resultScore.precision,
      recall: resultScore.recall,
      determinateCases: expectedLabels.length,
      unavailableCount: unknownCases.length,
      unavailableCases: unknownCases,
    });
    expect(oracleScore.falsePositives).toBe(0);
    expect(oracleScore.misses).toBe(0);
    expect(resultScore).toMatchObject({
      truePositives: 9,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unknownCases).toEqual([
      'unsafe-total-outside-enumeration',
      'missing-interval-stays-unknown',
    ]);
  });

  it('detects a missed complete identity and an extra complete identity', () => {
    const corpus = loadCorpus();
    const expected = corpus.cases
      .filter(({ determinate }) => determinate)
      .map(({ id, input, expected }) =>
        label(id, input.source, expected as unknown as RetryBackoffJitterEnvelopeCheck),
      );
    const missed = score(expected, expected.slice(1));
    expect(missed.misses).toBe(1);
    expect(missed.falsePositives).toBe(0);
    expect(missed.precision).toBe(1);
    expect(missed.recall).toBeCloseTo(8 / 9);

    const extra = score(expected, [...expected, { ...expected[0]!, id: 'spurious-extra' }]);
    expect(extra.falsePositives).toBe(1);
    expect(extra.misses).toBe(0);
    expect(extra.precision).toBeCloseTo(9 / 10);
    expect(extra.recall).toBe(1);
  });
});
