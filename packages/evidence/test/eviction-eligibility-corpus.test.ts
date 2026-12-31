import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  reviewCacheEvictionEligibility,
  type CacheEvictionEligibilityObservation as Observation,
} from '../src/cache-eviction-eligibility.js';

type Case = { id: string; title: string; input: unknown; expected: Observation[] };
type Result = { pr: string; observation: Observation };

const path = new URL(
  '../../../fixtures/evaluation/eviction-eligibility-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as { version: number; cases: Case[] };
const defect = 'expiry-only-without-expiring-families';

function findings(pr: string, observations: readonly Observation[]): Result[] {
  return observations
    .filter(({ code }) => code === defect)
    .map((observation) => ({ pr, observation }));
}

function score(expected: Result[], actual: Result[]) {
  const remaining = [...expected];
  for (const result of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, result));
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

describe('ScaleArchitect eviction eligibility corpus v1', () => {
  it('requires the seeded transition, three controls and a separate unassessed PR', () => {
    expect(corpus.version).toBe(1);
    expect(
      corpus.cases.map(({ id, expected }) => [id, ...expected.map(({ code }) => code)]).sort(),
    ).toEqual([
      ['pr-101', defect],
      ['pr-102', 'eligible'],
      ['pr-103', 'no-eligible-entries'],
      ['pr-104', 'explicit-no-eviction'],
      ['pr-105', 'evidence-incomplete'],
    ]);
  });

  it.each(corpus.cases)('$id: $title', ({ input, expected }) => {
    const result = reviewCacheEvictionEligibility(input);
    expect(result.version).toBe('1.0.0');
    expect(result.observations).toStrictEqual(expected);
  });

  it('scores only assessed PRs and counts duplicate findings as extras', () => {
    const assessed = corpus.cases.filter(({ expected }) =>
      expected.every(({ code }) => code !== 'evidence-incomplete'),
    );
    expect(assessed).toHaveLength(4);
    const expected = assessed.flatMap(({ id, expected }) => findings(id, expected));
    const actual = assessed.flatMap(({ id, input }) =>
      findings(id, reviewCacheEvictionEligibility(input).observations),
    );
    const measured = score(expected, actual);
    console.info('Eviction eligibility transition scores', {
      ...measured,
      unassessed: corpus.cases.length - assessed.length,
    });
    expect(measured).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    expect(score(expected, [...actual, ...actual])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
  });

  it('gives no credit for the right finding on another PR or at the wrong source', () => {
    const seed = corpus.cases.find(({ id }) => id === 'pr-101')!;
    const expected = findings(seed.id, seed.expected);
    const [result] = findings(seed.id, reviewCacheEvictionEligibility(seed.input).observations);
    expect(result).toBeDefined();
    const noCredit = { truePositives: 0, falsePositives: 1, misses: 1, precision: 0, recall: 0 };
    const observation = result!.observation;
    expect(score(expected, [{ pr: 'pr-102', observation }])).toEqual(noCredit);
    for (const role of ['capacity', 'policy', 'inventory', 'family']) {
      const sources = observation.sources.map((source) =>
        source.role === role ? { ...source, line: 99 } : source,
      );
      expect(
        score(expected, [{ pr: seed.id, observation: { ...observation, sources } }]),
        role,
      ).toEqual(noCredit);
    }
  });
});
