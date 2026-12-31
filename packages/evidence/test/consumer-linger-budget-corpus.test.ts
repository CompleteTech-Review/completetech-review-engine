import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { reviewQueueBatchLingerFit } from '../src/queue-batch-linger-fit.js';
import type { QueueBatchLingerFitObservation } from '../src/queue-batch-linger-fit.js';

type Observation = QueueBatchLingerFitObservation;
type Case = {
  id: string;
  status: 'complete' | 'inconclusive' | 'rejected';
  input: unknown;
  expectedObservations: Observation[];
};
type Corpus = { version: number; cases: Case[] };

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/consumer-linger-budget-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'linger-turns-alone-fit-into-overrun',
  'exact-combined-fit',
  'one-millisecond-overrun',
  'zero-linger',
  'same-queue-name-scope-alpha',
  'same-queue-name-scope-beta',
  'consumers-share-allowance-independently',
  'missing-processing-bound',
  'beyond-safe-integer-precision',
  'mismatched-revision',
];

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function score(actual: readonly Observation[], expected: readonly Observation[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(observation));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

function evaluate(item: Case): readonly Observation[] {
  return reviewQueueBatchLingerFit(item.input).observations;
}

function overrunLabels(observations: readonly Observation[]) {
  return observations.filter(({ code }) => code === 'possible-overrun');
}

describe('consumer batch linger budget corpus v1', () => {
  it('replays exact scoped observations and measures complete classifications', () => {
    const corpus = loadCorpus();
    let truePositives = 0;
    let extras = 0;
    let misses = 0;
    let inconclusiveCases = 0;
    let rejectedCases = 0;
    let cleanCases = 0;

    for (const item of corpus.cases) {
      if (item.status === 'rejected') {
        expect(() => evaluate(item), `${item.id}: rejected input`).toThrow(/revision/);
        rejectedCases++;
        continue;
      }
      const actual = evaluate(item);
      expect(canonical(actual), `${item.id}: complete observation set`).toBe(
        canonical(item.expectedObservations),
      );
      const expectedFindings = overrunLabels(item.expectedObservations);
      if (item.status === 'inconclusive') {
        inconclusiveCases++;
        continue;
      }
      const measured = score(overrunLabels(actual), expectedFindings);
      truePositives += measured.truePositives;
      extras += measured.extras;
      misses += measured.misses;
      if (expectedFindings.length === 0) cleanCases++;
    }

    const precisionDenominator = truePositives + extras;
    const recallDenominator = truePositives + misses;
    const precision = truePositives / precisionDenominator;
    const recall = truePositives / recallDenominator;
    console.info('consumer batch linger budget corpus scores', {
      truePositives,
      extras,
      misses,
      precision: `${truePositives}/${precisionDenominator}`,
      recall: `${truePositives}/${recallDenominator}`,
      inconclusiveCases,
      rejectedCases,
      cleanCases,
    });
    expect({ truePositives, extras, misses }).toEqual({ truePositives: 5, extras: 0, misses: 0 });
    expect({ precisionDenominator, recallDenominator, precision, recall }).toEqual({
      precisionDenominator: 5,
      recallDenominator: 5,
      precision: 1,
      recall: 1,
    });
    expect({ inconclusiveCases, rejectedCases, cleanCases }).toEqual({
      inconclusiveCases: 1,
      rejectedCases: 1,
      cleanCases: 3,
    });
  });

  it('keeps scopes in identities and preserves exact converted duration strings', () => {
    const corpus = loadCorpus();
    const alpha = corpus.cases.find(({ id }) => id === 'same-queue-name-scope-alpha')!;
    const beta = corpus.cases.find(({ id }) => id === 'same-queue-name-scope-beta')!;
    const alphaObservation = evaluate(alpha)[0]!;
    const betaObservation = evaluate(beta)[0]!;
    expect([alphaObservation.queue, alphaObservation.consumer]).toEqual([
      { scope: 'scope-alpha', name: 'events' },
      'consumer',
    ]);
    expect([betaObservation.queue, betaObservation.consumer]).toEqual([
      { scope: 'scope-beta', name: 'events' },
      'consumer',
    ]);
    expect(canonical(alphaObservation)).not.toBe(canonical(betaObservation));

    const precision = corpus.cases.find(({ id }) => id === 'beyond-safe-integer-precision')!;
    const observation = evaluate(precision)[0]!;
    expect(observation.lingerMilliseconds).toBe('1000');
    expect(observation.processingBoundMilliseconds).toBe('9007199254740991');
    expect(observation.allowanceMilliseconds).toBe('9007199254740991');
    expect(observation.requiredMilliseconds).toBe('9007199254741991');
    expect(observation.overrunMilliseconds).toBe('1000');
  });

  it('counts a wrong label as one extra and one missed observation', () => {
    const item = loadCorpus().cases.find(({ id }) => id === 'one-millisecond-overrun')!;
    const expected = overrunLabels(item.expectedObservations);
    const wrong = [{ ...expected[0]!, overrunMilliseconds: '2' }];
    expect(score(wrong, expected)).toEqual({ truePositives: 0, extras: 1, misses: 1 });
  });
});
