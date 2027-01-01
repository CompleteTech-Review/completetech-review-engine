import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  assessRetryAfterBudgets,
  type RetryAfterBudgetCheck,
  type RetryAfterBudgetInput,
} from '../src/retry-after-budget.js';

type OutcomeLabel = {
  source: NonNullable<RetryAfterBudgetCheck['source']>;
  reason: string;
  delaySource?: RetryAfterBudgetCheck['delaySource'];
  remainingBudgetMs?: number;
};
type CorpusCase = {
  id: string;
  input: RetryAfterBudgetInput;
  labels: { deadlineOverruns: OutcomeLabel[]; exhaustion: OutcomeLabel[] };
  expectedCheck?: Pick<RetryAfterBudgetCheck, 'status' | 'delaySource' | 'remainingBudgetMs'>;
  unscoredReason?: string;
};
type Corpus = { version: number; cases: CorpusCase[] };

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/retry-after-fit-corpus-v1/corpus.json', import.meta.url),
);
const expectedIds = [
  'seeded-server-delay-overrun',
  'corrected-server-delay-fits',
  'clean-backoff-dominant',
  'clean-tied-exact-fit',
  'clean-exhausted-attempt-limit',
  'unavailable-duration-unscored',
];
const identity = (item: OutcomeLabel) =>
  JSON.stringify([
    item.source.repository,
    item.source.revision,
    item.source.path,
    item.source.line,
    item.reason,
  ]);

function score(expected: readonly OutcomeLabel[], actual: readonly OutcomeLabel[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => identity(label) === identity(item));
    if (index < 0) continue;
    const [label] = remaining.splice(index, 1);
    expect(item.delaySource).toBe(label?.delaySource);
    expect(item.remainingBudgetMs).toBe(label?.remainingBudgetMs);
    truePositives++;
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

const label = (check: RetryAfterBudgetCheck): OutcomeLabel => ({
  source: check.source!,
  reason: check.reason!,
  ...(check.delaySource ? { delaySource: check.delaySource } : {}),
  ...(check.remainingBudgetMs !== undefined ? { remainingBudgetMs: check.remainingBudgetMs } : {}),
});

describe('retry-after fit corpus v1', () => {
  it('replays fixed seeded, corrected and clean revisions with separate overrun and exhaustion scores', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((item) => item.id).sort()).toEqual([...expectedIds].sort());
    expect(new Set(corpus.cases.map((item) => item.id)).size).toBe(corpus.cases.length);

    const expectedOverruns: OutcomeLabel[] = [];
    const actualOverruns: OutcomeLabel[] = [];
    const expectedExhaustion: OutcomeLabel[] = [];
    const actualExhaustion: OutcomeLabel[] = [];
    const unscored: string[] = [];

    for (const item of corpus.cases) {
      const check = assessRetryAfterBudgets([item.input]).checks[0]!;
      if (item.id === 'seeded-server-delay-overrun') {
        const input = item.input;
        expect(input.elapsedMs! + input.backoffDelayMs! + input.perAttemptMs!).toBeLessThanOrEqual(
          input.deadlineMs!,
        );
      }
      if (item.expectedCheck) expect(check).toMatchObject(item.expectedCheck);
      if (item.unscoredReason) {
        expect(check).toMatchObject({ status: 'unknown', reason: item.unscoredReason });
        unscored.push(item.id);
        continue;
      }
      if (check.status === 'exceeds') actualOverruns.push(label(check));
      if (check.status === 'exhausted') actualExhaustion.push(label(check));
      expectedOverruns.push(...item.labels.deadlineOverruns);
      expectedExhaustion.push(...item.labels.exhaustion);
    }

    const overrunScore = score(expectedOverruns, actualOverruns);
    const exhaustionScore = score(expectedExhaustion, actualExhaustion);
    console.info('deadline overrun score', overrunScore);
    console.info('exhaustion score', exhaustionScore);
    console.info('unscored cases', unscored);
    expect(overrunScore).toEqual({
      truePositives: 1,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(exhaustionScore).toEqual({
      truePositives: 1,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unscored).toEqual(['unavailable-duration-unscored']);

    const seeded = expectedOverruns[0]!;
    const perturbedLabel = [{ ...seeded, reason: 'attempts-exhausted' }];
    expect(score(perturbedLabel, actualOverruns)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
