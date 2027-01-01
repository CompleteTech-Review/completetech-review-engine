import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { reviewCacheExpiryConcentration } from '../src/cache-expiry-concentration.js';

type Scope = { environment: string; resource: string };
type Cache = Scope & {
  entries: { offsetSeconds: number | null; keyCount: number }[];
  expected:
    | { status: 'timing-unknown' }
    | {
        status: 'capacity-exceeded' | 'within-capacity';
        peakKeyCount: number;
        window: [number, number];
      };
};
type PullRequest = { id: string; caches: Cache[] };

const fixture = new URL(
  '../../../fixtures/evaluation/expiry-burst-corpus-v1/corpus.json',
  import.meta.url,
);
const { version, timeOrigin, windowSeconds, capacity, cases } = JSON.parse(
  readFileSync(fixture, 'utf8'),
) as {
  version: number;
  timeOrigin: string;
  windowSeconds: number;
  capacity: number;
  cases: PullRequest[];
};

function cohorts({ environment, resource, entries }: Cache) {
  return entries.map(({ offsetSeconds, keyCount }, index) => ({
    environment,
    resource,
    keyCount,
    timing: offsetSeconds === null ? { state: 'unknown' } : { state: 'instant', offsetSeconds },
    source: { file: `cache/${environment}/${resource}.yaml`, line: index + 1 },
  }));
}

// Count individual keys afresh at every integer second, without grouping or sliding sums.
function countExpiries({ entries }: Cache): Cache['expected'] {
  const events: number[] = [];
  for (const { offsetSeconds, keyCount } of entries) {
    if (offsetSeconds === null) return { status: 'timing-unknown' };
    for (let i = 0; i < keyCount; i++) events.push(offsetSeconds);
  }

  let peakKeyCount = 0;
  let first = 0;
  const last = Math.max(...events);
  for (let start = 0; start <= last; start++) {
    const inside = events.filter((t) => start <= t && t < start + windowSeconds);
    if (inside.length > peakKeyCount) {
      peakKeyCount = inside.length;
      // Witnesses start at an expiry. Moving up to the first included key loses none.
      first = Math.min(...inside);
    }
  }
  return {
    status: peakKeyCount > capacity ? 'capacity-exceeded' : 'within-capacity',
    peakKeyCount,
    window: [first, first + windowSeconds],
  };
}

function replay({ caches }: PullRequest, reverse = false) {
  const entries = caches.flatMap(cohorts);
  if (reverse) entries.reverse();
  return reviewCacheExpiryConcentration({ timeOrigin, windowSeconds, capacity, cohorts: entries })
    .observations;
}

function score(actual: Scope[], labels: Scope[]) {
  const remaining = [...labels];
  let truePositives = 0;
  for (const { environment, resource } of actual) {
    const index = remaining.findIndex(
      (label) => label.environment === environment && label.resource === resource,
    );
    if (index === -1) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return { truePositives, falsePositives: actual.length - truePositives, misses: remaining.length };
}

describe('cache expiry burst corpus v1', () => {
  it('pins the PRs and checks the independent labels by exhaustive counting', () => {
    expect({ version, windowSeconds, capacity }).toEqual({
      version: 1,
      windowSeconds: 5,
      capacity: 6,
    });
    expect(cases.map(({ id }) => id).sort()).toEqual([
      'at-capacity',
      'cross-bucket',
      'mixed-timing',
      'one-window-apart',
      'simultaneous',
      'staggered-repair',
    ]);
    for (const { id, caches } of cases) {
      expect(caches.length).toBeGreaterThan(0);
      for (const cache of caches) {
        // Keep the exhaustive count small and require combined load for every burst.
        expect(cache.entries.length).toBeGreaterThan(0);
        for (const { offsetSeconds, keyCount } of cache.entries) {
          expect(keyCount).toBeLessThanOrEqual(capacity);
          if (offsetSeconds !== null) expect(offsetSeconds).toBeLessThanOrEqual(2 * windowSeconds);
        }
        expect(countExpiries(cache), `${id} ${cache.environment} ${cache.resource}`).toStrictEqual(
          cache.expected,
        );
      }
    }
  });

  it('repairs the simultaneous burst by changing only expiry times', () => {
    const before = cases.find(({ id }) => id === 'simultaneous')!.caches;
    const after = cases.find(({ id }) => id === 'staggered-repair')!.caches;
    const inventory = (caches: Cache[]) =>
      caches.flatMap(cohorts).map(({ timing: _timing, ...entry }) => entry);
    expect(inventory(after)).toStrictEqual(inventory(before));
    expect(before[0]!.expected.status).toBe('capacity-exceeded');
    expect(after[0]!.expected.status).toBe('within-capacity');
  });

  it.each(cases)('checks peak windows, contributing sources and uncertainty for $id', (pr) => {
    const observations = replay(pr);
    expect(replay(pr, true)).toStrictEqual(observations);
    expect(observations).toHaveLength(
      pr.caches.filter(({ expected }) => expected.status !== 'within-capacity').length,
    );

    for (const cache of pr.caches) {
      const { environment, resource, expected } = cache;
      const scoped = observations.filter(
        (o) => o.environment === environment && o.resource === resource,
      );
      const sources = cohorts(cache).map(({ source }) => source);
      const common = {
        environment,
        resource,
        capacity,
        windowSeconds,
        sources,
        evidenceLevel: 'model_inferred',
      };
      if (expected.status === 'within-capacity') {
        expect(scoped).toStrictEqual([]);
      } else if (expected.status === 'timing-unknown') {
        expect(scoped).toStrictEqual([{ ...common, code: 'timing-unknown' }]);
      } else {
        const [start, end] = expected.window;
        const contributors = sources.filter((_, i) => {
          const t = cache.entries[i]!.offsetSeconds;
          return t !== null && start <= t && t < end;
        });
        expect(scoped).toStrictEqual([
          {
            ...common,
            code: 'capacity-exceeded',
            peakKeyCount: expected.peakKeyCount,
            witness: {
              windowStartOffsetSeconds: start,
              windowEndOffsetSeconds: end,
              peakKeyCount: expected.peakKeyCount,
              cohortCount: contributors.length,
              sources: contributors,
            },
          },
        ]);
      }
    }
  });

  it('scores capacity violations once per PR and scoped cache', () => {
    let truePositives = 0;
    let falsePositives = 0;
    let misses = 0;
    let cleanPRs = 0;
    let unknown = 0;
    for (const pr of cases) {
      const labels = pr.caches.filter(({ expected }) => expected.status === 'capacity-exceeded');
      const observations = replay(pr);
      const measured = score(
        observations.filter(({ code }) => code === 'capacity-exceeded'),
        labels,
      );
      truePositives += measured.truePositives;
      falsePositives += measured.falsePositives;
      misses += measured.misses;
      unknown += observations.filter(({ code }) => code === 'timing-unknown').length;
      if (pr.caches.every(({ expected }) => expected.status === 'within-capacity')) cleanPRs++;
    }
    const precision = truePositives / (truePositives + falsePositives);
    const recall = truePositives / (truePositives + misses);
    expect({ truePositives, falsePositives, misses, precision, recall, cleanPRs, unknown }).toEqual(
      {
        truePositives: 4,
        falsePositives: 0,
        misses: 0,
        precision: 1,
        recall: 1,
        cleanPRs: 3,
        unknown: 1,
      },
    );
  });

  it('counts a wrong scope as an extra and a miss, and a duplicate as an extra', () => {
    const pr = cases.find(({ id }) => id === 'cross-bucket')!;
    const labels = pr.caches.filter(({ expected }) => expected.status === 'capacity-exceeded');
    const actual = replay(pr);
    for (const change of [{ environment: 'staging' }, { resource: 'search' }]) {
      expect(score(actual, [{ ...labels[0]!, ...change }])).toEqual({
        truePositives: 0,
        falsePositives: 1,
        misses: 1,
      });
    }
    expect(score([...actual, ...actual], labels)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 0,
    });
  });
});
