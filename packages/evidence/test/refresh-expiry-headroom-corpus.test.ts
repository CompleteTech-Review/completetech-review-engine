import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  reviewCacheRefreshWindow,
  type CacheRefreshWindowObservation,
} from '../src/cache-refresh-window.js';

const factors = { ms: 1n, s: 1000n, m: 60_000n, h: 3_600_000n };
type Timing = [number, keyof typeof factors] | 'unknown';
type Policy = {
  environment: string;
  resource: string;
  line: number;
  expiry: Timing;
  refreshAfter: Timing;
  maxRefreshDuration: Timing;
  milliseconds: [number | null, number | null, number | null];
  label: 'seeded' | 'clean' | 'inconclusive';
  relation: string;
  expected: Pick<CacheRefreshWindowObservation, 'code' | 'completionMs' | 'headroomMs'>;
};
type Case = { id: string; policies: Policy[] };
type Observation = CacheRefreshWindowObservation & { caseId: string };

const path = new URL(
  '../../../fixtures/evaluation/refresh-expiry-headroom-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as { version: number; cases: Case[] };

function ticks(timing: Timing) {
  return timing === 'unknown' ? null : BigInt(timing[0]) * factors[timing[1]];
}

// Compare the time left at start with the work required, independently of the helper.
function timeline(policy: Policy) {
  const expiry = ticks(policy.expiry);
  const start = ticks(policy.refreshAfter);
  const duration = ticks(policy.maxRefreshDuration);
  expect([expiry, start, duration]).toEqual(
    policy.milliseconds.map((ms) => (ms === null ? null : BigInt(ms))),
  );
  if (expiry === null || start === null || duration === null) {
    return { label: 'inconclusive', relation: 'unknown', expected: { code: 'timing-unavailable' } };
  }

  const remaining = expiry - start;
  const margin = remaining - duration;
  const completionMs = Number(expiry - margin);
  if (margin > 0n) {
    return {
      label: 'clean',
      relation: 'finishes-before',
      expected: { code: 'positive-headroom', completionMs, headroomMs: Number(margin) },
    };
  }
  if (remaining < 0n) {
    return {
      label: 'seeded',
      relation: 'starts-after',
      expected: { code: 'refresh-starts-after-expiry', completionMs },
    };
  }
  return {
    label: 'seeded',
    relation: remaining === 0n ? 'starts-at' : margin === 0n ? 'finishes-at' : 'finishes-after',
    expected: { code: 'refresh-reaches-boundary', completionMs },
  };
}

function labelFor(caseId: string, policy: Policy): Observation {
  const { environment, resource, line, expected } = policy;
  const [expiryMs, refreshAfterMs, maxRefreshDurationMs] = policy.milliseconds;
  const file = `${caseId}.yaml`;
  return {
    caseId,
    environment,
    resource,
    ...expected,
    ...(expiryMs === null || refreshAfterMs === null || maxRefreshDurationMs === null
      ? {}
      : { expiryMs, refreshAfterMs, maxRefreshDurationMs }),
    sources: [
      { role: 'expiry', file, line },
      { role: 'schedule', file, line: line + 1 },
      { role: 'duration', file, line: line + 2 },
    ],
    evidenceLevel: 'model_inferred',
  };
}

function value(timing: Timing | number | null) {
  if (timing === 'unknown' || timing === null) return { state: 'unknown' };
  const [value, unit] = typeof timing === 'number' ? [timing, 'ms'] : timing;
  return { state: 'finite', value, unit };
}

function inputFor({ id, policies }: Case, units: 'mixed' | 'ms') {
  const entries = policies.map((policy) => {
    const { environment, resource, line } = policy;
    const source = (offset: number) => ({
      environment,
      resource,
      source: { file: `${id}.yaml`, line: line + offset },
    });
    const [expiry, start, duration] =
      units === 'ms'
        ? policy.milliseconds
        : [policy.expiry, policy.refreshAfter, policy.maxRefreshDuration];
    return {
      expiry: { ...source(0), expiry: value(expiry) },
      schedule: { ...source(1), refreshAfter: value(start) },
      duration: { ...source(2), maxRefreshDuration: value(duration) },
    };
  });
  return {
    expiries: entries.map((entry) => entry.expiry),
    schedules: entries.map((entry) => entry.schedule).reverse(),
    durations: entries.map((entry) => entry.duration),
  };
}

function replay(item: Case): Observation[] {
  const mixed = inputFor(item, 'mixed');
  const equivalent = inputFor(item, 'ms');
  expect(equivalent, item.id).not.toEqual(mixed);
  const result = reviewCacheRefreshWindow(mixed);
  expect(result.unit).toBe('ms');
  expect(reviewCacheRefreshWindow(equivalent), item.id).toStrictEqual(result);
  return result.observations.map((observation) => ({ caseId: item.id, ...observation }));
}

function score(actual: Observation[], expected: Observation[]) {
  const remaining = [...expected];
  for (const observation of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index >= 0) remaining.splice(index, 1);
  }
  const misses = remaining.length;
  const truePositives = expected.length - misses;
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

const labels = corpus.cases.flatMap(({ id, policies }) =>
  policies.map((policy) => labelFor(id, policy)),
);
const seeded = corpus.cases.flatMap(({ id, policies }) =>
  policies.filter((policy) => policy.label === 'seeded').map((policy) => labelFor(id, policy)),
);

function findings(observations: Observation[]) {
  return observations.filter(
    ({ code }) => code !== 'positive-headroom' && code !== 'timing-unavailable',
  );
}

describe('cache refresh expiry headroom corpus v1', () => {
  it('pins the labeled cases and checks each window against an integer timeline', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'catalog-policies',
      'duration-exact',
      'duration-over-by-one',
      'duration-short-by-one',
      'start-after-expiry',
      'start-at-expiry',
      'start-for-exact-finish',
      'start-for-one-over',
      'start-with-one-to-spare',
    ]);
    for (const { id, policies } of corpus.cases) {
      expect(policies.length).toBeGreaterThan(0);
      for (const policy of policies) {
        const { label, relation, expected } = policy;
        expect(timeline(policy), `${id} ${policy.environment}/${policy.resource}`).toEqual({
          label,
          relation,
          expected,
        });
      }
    }
  });

  it('matches every observation once and scores only defects across equivalent windows', () => {
    const observations = corpus.cases.flatMap(replay);
    expect(score(observations, labels)).toEqual({
      truePositives: 14,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(observations.filter(({ code }) => code === 'positive-headroom')).toHaveLength(3);
    expect(observations.filter(({ code }) => code === 'timing-unavailable')).toHaveLength(3);
    const measured = score(findings(observations), seeded);
    console.info('Refresh expiry headroom defects', measured);
    expect(measured).toEqual({
      truePositives: 8,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('loses both matches when the same-code catalog findings trade resources', () => {
    const actual = findings(corpus.cases.flatMap(replay));
    const pair = actual.filter(({ caseId }) => caseId === 'catalog-policies');
    expect(pair.map(({ environment, resource, code }) => [environment, resource, code])).toEqual([
      ['prod', 'catalog', 'refresh-reaches-boundary'],
      ['prod', 'catalog-v2', 'refresh-reaches-boundary'],
    ]);
    const swapped = actual.map((observation) => {
      if (observation === pair[0]) return { ...observation, resource: pair[1]!.resource };
      if (observation === pair[1]) return { ...observation, resource: pair[0]!.resource };
      return observation;
    });
    expect(score(swapped, seeded)).toEqual({
      truePositives: 6,
      falsePositives: 2,
      misses: 2,
      precision: 0.75,
      recall: 0.75,
    });
  });

  it('charges a duplicate finding as a false positive', () => {
    const actual = findings(corpus.cases.flatMap(replay));
    expect(score([...actual, actual[0]!], seeded)).toEqual({
      truePositives: 8,
      falsePositives: 1,
      misses: 0,
      precision: 8 / 9,
      recall: 1,
    });
  });
});
