import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  assessLoopQueryPoolWaves,
  type LoopQueryPoolWaveGroup,
  type LoopQueryPoolWaveSite,
  type LoopQueryPoolWaveSnapshot,
} from '../src/loop-query-pool-waves.js';

type GroupLabel = { groupIdentity: string; beforeWaves: number; afterWaves: number; delta: number };
type Case = {
  id: string;
  tags?: string[];
  before: LoopQueryPoolWaveSnapshot;
  after: LoopQueryPoolWaveSnapshot;
  expectedGroups?: GroupLabel[];
  unavailableReason?: string;
};
const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/shared-pool-contention-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

function score(expected: readonly string[], actual: readonly string[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const value of actual) {
    const index = unmatched.indexOf(value);
    if (index < 0) continue;
    unmatched.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const misses = unmatched.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision:
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : null,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : null,
  };
}

// Test-only reference model: explicitly place every call into finite pool slots.
function slotWaves(group: LoopQueryPoolWaveGroup, sites: readonly LoopQueryPoolWaveSite[]): number {
  const byKey = new Map(
    sites.map((site) => [
      `${site.functionIdentity.length}:${site.functionIdentity}${site.siteIdentity}`,
      site,
    ]),
  );
  const demandByPool = new Map<string, { capacity: number; counts: number[] }>();
  for (const member of group.sites) {
    const site = byKey.get(
      `${member.functionIdentity.length}:${member.functionIdentity}${member.siteIdentity}`,
    )!;
    if (!site.pool || site.callCount === null) throw new Error('oracle input unavailable');
    const demand = demandByPool.get(site.pool.poolIdentity) ?? {
      capacity: site.pool.capacity,
      counts: [],
    };
    demand.counts.push(site.callCount);
    demandByPool.set(site.pool.poolIdentity, demand);
  }
  let maximum = 0;
  for (const { capacity, counts } of demandByPool.values()) {
    const remaining = [...counts];
    let waves = 0;
    while (remaining.some((count) => count > 0)) {
      let slots = capacity;
      for (let i = 0; i < remaining.length && slots > 0; i++) {
        const placed = Math.min(slots, remaining[i]!);
        remaining[i] = remaining[i]! - placed;
        slots -= placed;
      }
      waves++;
    }
    maximum = Math.max(maximum, waves);
  }
  return maximum;
}

const identity = (label: GroupLabel) => JSON.stringify(label);

describe('shared pool contention corpus v1', () => {
  it('replays complete labels against an explicit slot oracle and scores exact identities', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: Case[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'fixed-individual-waves-shared-demand-rises',
        'inconsistent-capacities',
        'second-pool-dominates-maximum',
        'separate-dispatch-groups-reuse-capacity',
        'unknown-membership',
        'zero-work',
      ].sort(),
    );

    const expectedIdentities: string[] = [];
    const observedIdentities: string[] = [];
    const unavailable: Record<string, number> = {};
    for (const item of corpus.cases) {
      if (item.unavailableReason) {
        unavailable[item.unavailableReason] = (unavailable[item.unavailableReason] ?? 0) + 1;
        if (item.unavailableReason === 'inconsistent-pool-capacity') {
          expect(
            () => assessLoopQueryPoolWaves({ before: item.before, after: item.after }),
            item.id,
          ).toThrow();
        } else {
          expect(
            assessLoopQueryPoolWaves({ before: item.before, after: item.after }),
            item.id,
          ).toMatchObject({ status: 'inconclusive' });
        }
        continue;
      }

      const result = assessLoopQueryPoolWaves({ before: item.before, after: item.after });
      expect(result.status, item.id).toBe('complete');
      if (result.status !== 'complete') throw new Error(`unexpected unavailable case: ${item.id}`);
      const actual: GroupLabel[] = result.groups.map((group) => ({
        groupIdentity: group.groupIdentity,
        beforeWaves: group.before.minimumWaves,
        afterWaves: group.after.minimumWaves,
        delta: group.after.minimumWaves - group.before.minimumWaves,
      }));
      expect(actual).toEqual(item.expectedGroups);
      for (const group of result.groups) {
        const beforeGroup = item.before.groups.find(
          ({ groupIdentity }) => groupIdentity === group.groupIdentity,
        )!;
        const afterGroup = item.after.groups.find(
          ({ groupIdentity }) => groupIdentity === group.groupIdentity,
        )!;
        expect(group.before.minimumWaves, `${item.id}: before slot oracle`).toBe(
          slotWaves(beforeGroup, item.before.sites),
        );
        expect(group.after.minimumWaves, `${item.id}: after slot oracle`).toBe(
          slotWaves(afterGroup, item.after.sites),
        );
      }
      expectedIdentities.push(...item.expectedGroups!.map(identity));
      observedIdentities.push(...actual.map(identity));
    }

    expect(unavailable).toEqual({ 'inconsistent-pool-capacity': 1, 'unknown-pool-membership': 1 });
    expect(score(expectedIdentities, observedIdentities)).toEqual({
      truePositives: 5,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    const corrupted = [
      ...observedIdentities.slice(1),
      JSON.stringify({ groupIdentity: 'extra', beforeWaves: 0, afterWaves: 1, delta: 1 }),
    ];
    expect(score(expectedIdentities, corrupted)).toEqual({
      truePositives: 4,
      falsePositives: 1,
      misses: 1,
      precision: 0.8,
      recall: 0.8,
    });
    console.info('Shared pool contention local scores', {
      ...score(expectedIdentities, observedIdentities),
      unavailable,
    });
  });
});
