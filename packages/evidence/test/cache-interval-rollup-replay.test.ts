import { describe, expect, it } from 'vitest';
import {
  createToolCacheIntervalSampler,
  type ToolCacheIntervalMetrics,
} from '../src/cache-interval-metrics.js';
import {
  deliverToolCacheReport,
  type ToolCacheReportSink,
} from '../src/tool-cache-report-delivery.js';
import type { ToolCacheReport } from '../src/tool-cache-report.js';
import {
  MemoryToolResultStore,
  getOrExecuteToolResult,
  type ToolResultKey,
} from '../src/tool-result-cache.js';

const CATALOG = ['alpha', 'beta', 'gamma', 'unused'] as const;
type CatalogTool = (typeof CATALOG)[number];

interface ToolTally {
  hits: number;
  misses: number;
  evictions: number;
}

interface IntervalExpectation {
  readonly label: string;
  readonly tools: Record<CatalogTool, ToolTally>;
  readonly retainedOutputBytes: number;
}

const makeKey = (toolId: CatalogTool, blobChar: string, tenantId = 'tenant-a'): ToolResultKey => ({
  tenantId,
  toolId,
  version: '1.0.0',
  configDigest: 'b'.repeat(64),
  blobDigest: blobChar.repeat(64),
});

const payload = (size: number, fill = 1): Uint8Array => new Uint8Array(size).fill(fill);

const entryByTool = (report: ToolCacheReport | ToolCacheIntervalMetrics, toolId: CatalogTool) => {
  const entry = report.tools.find((item) => item.toolId === toolId);
  if (!entry) throw new Error(`Missing tool entry: ${toolId}`);
  return entry;
};

const emptyTallies = (): Record<CatalogTool, ToolTally> => ({
  alpha: { hits: 0, misses: 0, evictions: 0 },
  beta: { hits: 0, misses: 0, evictions: 0 },
  gamma: { hits: 0, misses: 0, evictions: 0 },
  unused: { hits: 0, misses: 0, evictions: 0 },
});

const snapshotReport = (report: ToolCacheReport) => ({
  tools: report.tools.map((entry) => ({ ...entry })),
  retainedOutputBytes: report.retainedOutputBytes,
  byteBudget: report.byteBudget,
});

async function runCoreWorkload(
  store: MemoryToolResultStore,
  hooks?: {
    onCheckpoint?: (label: string, expected: IntervalExpectation) => Promise<void> | void;
    onMidIntervalDelivery?: () => Promise<void>;
  },
): Promise<IntervalExpectation[]> {
  const expectations: IntervalExpectation[] = [];

  // Interval 1: unequal small burst + tenant separation (same tool/blob, different tenant).
  {
    const t = emptyTallies();
    const a1 = await getOrExecuteToolResult(store, makeKey('alpha', '1', 'tenant-a'), async () => ({
      status: 'succeeded',
      output: payload(3, 10),
    }));
    expect(a1.status).toBe('succeeded');
    t.alpha.hits += 1;

    // Different tenant with identical tool/version/config/blob must miss independently.
    const a1b = await getOrExecuteToolResult(
      store,
      makeKey('alpha', '1', 'tenant-b'),
      async () => ({ status: 'succeeded', output: payload(2, 11) }),
    );
    expect(a1b.status).toBe('succeeded');
    t.alpha.misses += 1;

    const a1bHit = await getOrExecuteToolResult(
      store,
      makeKey('alpha', '1', 'tenant-b'),
      async () => {
        throw new Error('Unexpected execution on tenant-b cache hit');
      },
    );
    expect(a1bHit.status).toBe('succeeded');
    t.alpha.hits += 1;

    // Failed execution counts a miss for beta without inserting bytes.
    const bFail = await getOrExecuteToolResult(
      store,
      makeKey('beta', '2', 'tenant-b'),
      async () => ({ status: 'failed' }),
    );
    expect(bFail.status).toBe('failed');
    t.beta.misses += 1;

    const exp: IntervalExpectation = {
      label: 'tenant-separated-burst',
      tools: t,
      retainedOutputBytes: 12,
    };
    expectations.push(exp);
    await hooks?.onCheckpoint?.(exp.label, exp);
  }

  // Interval 2: idle interval with zero lookups and zero evictions.
  {
    const exp: IntervalExpectation = {
      label: 'idle',
      tools: emptyTallies(),
      retainedOutputBytes: 12,
    };
    expectations.push(exp);
    await hooks?.onCheckpoint?.(exp.label, exp);
  }

  // Interval 3: replacement (same key, smaller byte length) followed by eviction.
  // Before put: LRU order is beta-a(4), gamma-a(3), alpha-a(3), alpha-b(2).
  {
    const t = emptyTallies();
    const replaced = store.put(makeKey('alpha', '1', 'tenant-a'), payload(2, 20));
    expect(replaced).toBe(true);
    // Replacement moves alpha-a to MRU and reduces bytesUsed from 12 to 11 without eviction.
    // LRU order is now: beta-a(4), gamma-a(3), alpha-b(2), alpha-a(2).

    const g4 = await getOrExecuteToolResult(store, makeKey('gamma', '4', 'tenant-b'), async () => ({
      status: 'succeeded',
      output: payload(5, 30),
    }));
    expect(g4.status).toBe('succeeded');
    t.gamma.misses += 1;
    // 11 + 5 = 16 > 12 -> evicts oldest (beta-a, 4 bytes) -> 7 + 5 = 12.
    t.beta.evictions += 1;

    const exp: IntervalExpectation = {
      label: 'replacement-and-eviction',
      tools: t,
      retainedOutputBytes: 12,
    };
    expectations.push(exp);
    await hooks?.onCheckpoint?.(exp.label, exp);
  }

  // Interval 4: larger high-hit burst on alpha to demonstrate lookup-weighted rollup.
  {
    const t = emptyTallies();
    for (let i = 0; i < 9; i += 1) {
      const hit = await getOrExecuteToolResult(
        store,
        makeKey('alpha', '1', 'tenant-a'),
        async () => {
          throw new Error('Unexpected execution on alpha warm hit');
        },
      );
      expect(hit.status).toBe('succeeded');
      t.alpha.hits += 1;
    }
    const miss = await getOrExecuteToolResult(
      store,
      makeKey('alpha', '5', 'tenant-a'),
      async () => ({ status: 'failed' }),
    );
    expect(miss.status).toBe('failed');
    t.alpha.misses += 1;

    const exp: IntervalExpectation = {
      label: 'large-alpha-burst',
      tools: t,
      retainedOutputBytes: 12,
    };
    expectations.push(exp);
    await hooks?.onCheckpoint?.(exp.label, exp);
  }

  // Interval 5: hit refreshes gamma-a, a delivery rejects, then beta insert evicts alpha-b.
  // Before hit: LRU order is gamma-a(3), alpha-b(2), gamma-b(5), alpha-a(2).
  // After gamma-a hit: LRU order is alpha-b(2), gamma-b(5), alpha-a(2), gamma-a(3).
  {
    const t = emptyTallies();
    const gHit = await getOrExecuteToolResult(
      store,
      makeKey('gamma', '3', 'tenant-a'),
      async () => {
        throw new Error('Unexpected execution on gamma-a hit');
      },
    );
    expect(gHit.status).toBe('succeeded');
    t.gamma.hits += 1;

    await hooks?.onMidIntervalDelivery?.();

    const b6 = await getOrExecuteToolResult(store, makeKey('beta', '6', 'tenant-b'), async () => ({
      status: 'succeeded',
      output: payload(2, 40),
    }));
    expect(b6.status).toBe('succeeded');
    t.beta.misses += 1;
    // 12 + 2 = 14 > 12 -> evicts oldest (alpha-b, 2 bytes) -> 10 + 2 = 12.
    t.alpha.evictions += 1;

    const exp: IntervalExpectation = {
      label: 'rejected-delivery-and-eviction',
      tools: t,
      retainedOutputBytes: 12,
    };
    expectations.push(exp);
    await hooks?.onCheckpoint?.(exp.label, exp);
  }

  return expectations;
}

async function seedNonemptyBaseline(store: MemoryToolResultStore): Promise<void> {
  // alpha-a: miss (3B) + hit -> LRU: [alpha-a(3)]
  await getOrExecuteToolResult(store, makeKey('alpha', '1', 'tenant-a'), async () => ({
    status: 'succeeded',
    output: payload(3, 1),
  }));
  await getOrExecuteToolResult(store, makeKey('alpha', '1', 'tenant-a'), async () => {
    throw new Error('Unexpected execution on baseline alpha hit');
  });
  // beta-a: miss (4B) -> LRU: [alpha-a(3), beta-a(4)]
  await getOrExecuteToolResult(store, makeKey('beta', '2', 'tenant-a'), async () => ({
    status: 'succeeded',
    output: payload(4, 2),
  }));
  // gamma-a: miss (3B) -> LRU: [alpha-a(3), beta-a(4), gamma-a(3)], bytesUsed = 10
  await getOrExecuteToolResult(store, makeKey('gamma', '3', 'tenant-a'), async () => ({
    status: 'succeeded',
    output: payload(3, 3),
  }));
}

describe('cache interval rollup replay', () => {
  it('reconciles per-interval samples with cumulative delivered reports from a nonempty baseline', async () => {
    const store = new MemoryToolResultStore(12);
    const deliveredReports: ToolCacheReport[] = [];
    const acceptingSink: ToolCacheReportSink = async (report) => {
      deliveredReports.push(report);
    };
    const rejectingSink: ToolCacheReportSink = async () => {
      throw new Error('synthetic sink failure detail must stay hidden');
    };

    await seedNonemptyBaseline(store);

    const baselineDelivery = await deliverToolCacheReport(store, CATALOG, acceptingSink);
    expect(baselineDelivery.status).toBe('delivered');
    const baselineReport = baselineDelivery.report;
    expect(baselineReport).toEqual({
      tools: [
        { toolId: 'alpha', hits: 1, misses: 1, evictions: 0, hitRate: 0.5 },
        { toolId: 'beta', hits: 0, misses: 1, evictions: 0, hitRate: 0 },
        { toolId: 'gamma', hits: 0, misses: 1, evictions: 0, hitRate: 0 },
        { toolId: 'unused', hits: 0, misses: 0, evictions: 0, hitRate: null },
      ],
      retainedOutputBytes: 10,
      byteBudget: 12,
    });

    const sampler = createToolCacheIntervalSampler(store, CATALOG);
    const samples: ToolCacheIntervalMetrics[] = [];
    let rejectedReport: ToolCacheReport | undefined;
    let rejectedSnapshot: ReturnType<typeof snapshotReport> | undefined;

    const expectations = await runCoreWorkload(store, {
      onCheckpoint: (_label, expected) => {
        const sample = sampler.sample();
        expect(Object.isFrozen(sample)).toBe(true);
        expect(Object.isFrozen(sample.tools)).toBe(true);
        for (const entry of sample.tools) {
          expect(Object.isFrozen(entry)).toBe(true);
        }
        expect(sample.retainedOutputBytes).toBe(expected.retainedOutputBytes);
        expect(sample.byteBudget).toBe(12);
        for (const toolId of CATALOG) {
          const tally = expected.tools[toolId];
          const lookups = tally.hits + tally.misses;
          expect(entryByTool(sample, toolId)).toEqual({
            toolId,
            hits: tally.hits,
            misses: tally.misses,
            evictions: tally.evictions,
            hitRate: lookups === 0 ? null : tally.hits / lookups,
          });
        }
        samples.push(sample);
      },
      onMidIntervalDelivery: async () => {
        const failed = await deliverToolCacheReport(store, CATALOG, rejectingSink);
        expect(failed.status).toBe('failed');
        if (failed.status !== 'failed') throw new Error('Expected failed delivery');
        expect(failed.reason).toBe('sink_rejected');
        expect(Object.isFrozen(failed)).toBe(true);
        expect(Object.isFrozen(failed.report)).toBe(true);
        rejectedReport = failed.report;
        rejectedSnapshot = snapshotReport(failed.report);
      },
    });

    expect(samples).toHaveLength(expectations.length);
    expect(rejectedReport).toBeDefined();
    expect(rejectedSnapshot).toBeDefined();

    // Deliver the final cumulative report after the rejected attempt.
    const finalDelivery = await deliverToolCacheReport(store, CATALOG, acceptingSink);
    expect(finalDelivery.status).toBe('delivered');
    const finalReport = finalDelivery.report;
    expect(deliveredReports).toHaveLength(2);
    expect(deliveredReports[0]).toBe(baselineReport);
    expect(deliveredReports[1]).toBe(finalReport);

    // Rejected report snapshot must remain unchanged after subsequent eviction and delivery.
    expect(snapshotReport(rejectedReport!)).toEqual(rejectedSnapshot);
    expect(rejectedReport).not.toEqual(finalReport);

    // Reconcile summed interval deltas against cumulative report differences.
    for (const toolId of CATALOG) {
      const sumHits = samples.reduce((acc, s) => acc + entryByTool(s, toolId).hits, 0);
      const sumMisses = samples.reduce((acc, s) => acc + entryByTool(s, toolId).misses, 0);
      const sumEvictions = samples.reduce((acc, s) => acc + entryByTool(s, toolId).evictions, 0);

      const base = entryByTool(baselineReport, toolId);
      const end = entryByTool(finalReport, toolId);

      expect(sumHits).toBe(end.hits - base.hits);
      expect(sumMisses).toBe(end.misses - base.misses);
      expect(sumEvictions).toBe(end.evictions - base.evictions);

      const totalLookups = sumHits + sumMisses;
      const weightedRate = totalLookups === 0 ? null : sumHits / totalLookups;
      const deltaLookups = end.hits - base.hits + (end.misses - base.misses);
      const deltaRate = deltaLookups === 0 ? null : (end.hits - base.hits) / deltaLookups;
      expect(weightedRate).toBe(deltaRate);
    }

    // Idle interval has zero counter deltas and null hitRate while retaining point-in-time bytes.
    const idleSample = samples[1]!;
    expect(idleSample.retainedOutputBytes).toBe(12);
    for (const toolId of CATALOG) {
      expect(entryByTool(idleSample, toolId)).toEqual({
        toolId,
        hits: 0,
        misses: 0,
        evictions: 0,
        hitRate: null,
      });
    }

    // Unused tool remains zero with null hitRate across every interval and report.
    expect(entryByTool(baselineReport, 'unused').hitRate).toBeNull();
    expect(entryByTool(finalReport, 'unused').hitRate).toBeNull();
    for (const sample of samples) {
      expect(entryByTool(sample, 'unused')).toEqual({
        toolId: 'unused',
        hits: 0,
        misses: 0,
        evictions: 0,
        hitRate: null,
      });
    }

    // Demonstrate why overall hit rate must be weighted by lookups, not averaged across intervals.
    const alphaRates = samples
      .map((s) => entryByTool(s, 'alpha').hitRate)
      .filter((rate): rate is number => rate !== null);
    expect(alphaRates).toEqual([2 / 3, 9 / 10]);
    const unweightedMean = alphaRates.reduce((a, b) => a + b, 0) / alphaRates.length;
    const alphaWeighted = 11 / 13;
    expect(Math.abs(unweightedMean - alphaWeighted)).toBeGreaterThan(0.05);

    const alphaBase = entryByTool(baselineReport, 'alpha');
    const alphaEnd = entryByTool(finalReport, 'alpha');
    expect(
      (alphaEnd.hits - alphaBase.hits) /
        (alphaEnd.hits - alphaBase.hits + (alphaEnd.misses - alphaBase.misses)),
    ).toBe(alphaWeighted);

    // Demonstrate that retainedOutputBytes is a point-in-time observation, not a summable delta.
    const sumRetainedBytes = samples.reduce((acc, s) => acc + s.retainedOutputBytes, 0);
    expect(sumRetainedBytes).toBe(60);
    expect(finalReport.retainedOutputBytes).toBe(12);
    expect(finalReport.retainedOutputBytes - baselineReport.retainedOutputBytes).toBe(2);
    expect(sumRetainedBytes).not.toBe(finalReport.retainedOutputBytes);
    expect(sumRetainedBytes).not.toBe(
      finalReport.retainedOutputBytes - baselineReport.retainedOutputBytes,
    );
  });

  it('produces identical eviction order and cumulative counters with or without sampling and rejected delivery', async () => {
    const observed = new MemoryToolResultStore(12);
    const control = new MemoryToolResultStore(12);

    await seedNonemptyBaseline(observed);
    await seedNonemptyBaseline(control);

    const sampler = createToolCacheIntervalSampler(observed, CATALOG);
    const rejected: ToolCacheReportSink = async () => {
      throw new Error('rejected');
    };
    const accepted: ToolCacheReportSink = async () => {};

    await runCoreWorkload(observed, {
      onCheckpoint: () => {
        sampler.sample();
      },
      onMidIntervalDelivery: async () => {
        const res = await deliverToolCacheReport(observed, CATALOG, rejected);
        expect(res.status).toBe('failed');
      },
    });
    const finalObserved = await deliverToolCacheReport(observed, CATALOG, accepted);
    expect(finalObserved.status).toBe('delivered');

    await runCoreWorkload(control);

    expect(observed.bytesUsed).toBe(control.bytesUsed);
    expect(observed.byteBudget).toBe(control.byteBudget);
    for (const toolId of CATALOG) {
      expect(observed.metrics(toolId)).toEqual(control.metrics(toolId));
    }

    // Verify exact surviving entries match on both stores.
    const keys: ToolResultKey[] = [
      makeKey('alpha', '1', 'tenant-a'), // retained (replaced to 2B)
      makeKey('alpha', '1', 'tenant-b'), // evicted in interval 5
      makeKey('beta', '2', 'tenant-a'), // evicted in interval 3
      makeKey('beta', '6', 'tenant-b'), // retained (2B)
      makeKey('gamma', '3', 'tenant-a'), // retained (3B, refreshed in interval 5)
      makeKey('gamma', '4', 'tenant-b'), // retained (5B)
    ];
    for (const key of keys) {
      const obsHit = observed.get(key);
      const ctrlHit = control.get(key);
      expect(obsHit !== undefined).toBe(ctrlHit !== undefined);
      expect(obsHit).toEqual(ctrlHit);
    }
  });
});
