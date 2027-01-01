import { describe, expect, it } from 'vitest';
import {
  createToolCacheIntervalSampler,
  type ToolCacheIntervalMetrics,
} from '../src/cache-interval-metrics.js';
import {
  aggregateWorkerToolCacheIntervals,
  type AggregatedToolCacheIntervalEntry,
  type WorkerToolCacheIntervalSample,
} from '../src/cache-worker-interval-aggregation.js';
import {
  MemoryToolResultStore,
  getOrExecuteToolResult,
  type ToolResultKey,
} from '../src/tool-result-cache.js';

const CATALOG = ['alpha', 'beta', 'silent'] as const;
type CatalogTool = (typeof CATALOG)[number];

const makeKey = (toolId: CatalogTool, blobChar: string, tenantId = 'tenant-a'): ToolResultKey => ({
  tenantId,
  toolId,
  version: '1.0.0',
  configDigest: 'a'.repeat(64),
  blobDigest: blobChar.repeat(64),
});

const payload = (size: number, fill = 1): Uint8Array => new Uint8Array(size).fill(fill);

const entryByTool = (
  tools: readonly AggregatedToolCacheIntervalEntry[],
  toolId: CatalogTool,
): AggregatedToolCacheIntervalEntry => {
  const entry = tools.find((item) => item.toolId === toolId);
  if (!entry) throw new Error(`Missing tool entry: ${toolId}`);
  return entry;
};

describe('aggregateWorkerToolCacheIntervals', () => {
  it('sums a hot worker and a low-volume worker with opposite hit rates using real samplers', async () => {
    const hotStore = new MemoryToolResultStore(32);
    const quietStore = new MemoryToolResultStore(32);

    // Seed both stores so baseline entries exist before the interval starts.
    await getOrExecuteToolResult(hotStore, makeKey('alpha', '1'), async () => ({
      status: 'succeeded',
      output: payload(4, 1),
    }));
    await getOrExecuteToolResult(quietStore, makeKey('alpha', '2'), async () => ({
      status: 'succeeded',
      output: payload(6, 2),
    }));

    const hotSampler = createToolCacheIntervalSampler(hotStore, CATALOG);
    const quietSampler = createToolCacheIntervalSampler(quietStore, CATALOG);

    // Hot worker: 9 hits, 1 miss on alpha (90% hit rate); 2 hits on beta.
    for (let index = 0; index < 9; index += 1) {
      const hit = await getOrExecuteToolResult(hotStore, makeKey('alpha', '1'), async () => ({
        status: 'succeeded',
        output: payload(4, 1),
      }));
      expect(hit.status).toBe('succeeded');
    }
    await getOrExecuteToolResult(hotStore, makeKey('alpha', '3'), async () => ({
      status: 'succeeded',
      output: payload(4, 3),
    }));
    await getOrExecuteToolResult(hotStore, makeKey('beta', '4'), async () => ({
      status: 'succeeded',
      output: payload(4, 4),
    }));
    await getOrExecuteToolResult(hotStore, makeKey('beta', '4'), async () => ({
      status: 'succeeded',
      output: payload(4, 4),
    }));

    // Low-volume worker: 0 hits, 2 misses on alpha (0% hit rate).
    await getOrExecuteToolResult(quietStore, makeKey('alpha', '5'), async () => ({
      status: 'succeeded',
      output: payload(4, 5),
    }));
    await getOrExecuteToolResult(quietStore, makeKey('alpha', '6'), async () => ({
      status: 'succeeded',
      output: payload(4, 6),
    }));

    const hotSample = hotSampler.sample();
    const quietSample = quietSampler.sample();

    const rollup = aggregateWorkerToolCacheIntervals({
      windowId: '2027-01-01T12:00:00Z',
      expectedWorkerIds: ['worker-hot-1', 'worker-quiet-2'],
      trustedToolIds: CATALOG,
      samples: [
        { workerId: 'worker-hot-1', windowId: '2027-01-01T12:00:00Z', metrics: hotSample },
        { workerId: 'worker-quiet-2', windowId: '2027-01-01T12:00:00Z', metrics: quietSample },
      ],
    });

    expect(rollup.status).toBe('complete');
    if (rollup.status !== 'complete') throw new Error('Expected complete rollup');

    expect(rollup.windowId).toBe('2027-01-01T12:00:00Z');
    expect(rollup.expectedWorkerCount).toBe(2);
    expect(rollup.reportedWorkerCount).toBe(2);
    expect(rollup.missingWorkerCount).toBe(0);

    // Lookup-weighted rate: (9 + 0) / (9 + 3) = 9/12 = 0.75, NOT unweighted mean (0.9 + 0) / 2 = 0.45.
    const alpha = entryByTool(rollup.tools, 'alpha');
    expect(alpha).toEqual({
      toolId: 'alpha',
      hits: 9,
      misses: 3,
      evictions: 0,
      hitRate: 9 / 12,
    });

    const beta = entryByTool(rollup.tools, 'beta');
    expect(beta).toEqual({
      toolId: 'beta',
      hits: 1,
      misses: 1,
      evictions: 0,
      hitRate: 0.5,
    });

    const silent = entryByTool(rollup.tools, 'silent');
    expect(silent).toEqual({
      toolId: 'silent',
      hits: 0,
      misses: 0,
      evictions: 0,
      hitRate: null,
    });

    // Byte gauges are kept separate from per-tool interval counters.
    expect(rollup.gauges).toEqual({
      totalRetainedOutputBytes: hotStore.bytesUsed + quietStore.bytesUsed,
      totalByteBudget: 64,
      maxRetainedOutputBytes: Math.max(hotStore.bytesUsed, quietStore.bytesUsed),
      maxByteBudget: 32,
      budgetExceeded: false,
    });

    // Worker identities must never appear anywhere in the serialized rollup.
    const serialized = JSON.stringify(rollup);
    expect(serialized).not.toContain('worker-hot-1');
    expect(serialized).not.toContain('worker-quiet-2');

    // Returned objects are deeply frozen.
    expect(Object.isFrozen(rollup)).toBe(true);
    expect(Object.isFrozen(rollup.tools)).toBe(true);
    expect(Object.isFrozen(rollup.gauges)).toBe(true);
    expect(Object.isFrozen(alpha)).toBe(true);
  });

  it('distinguishes a genuine zero-lookup interval from incomplete worker participation', () => {
    const storeA = new MemoryToolResultStore(16);
    const storeB = new MemoryToolResultStore(16);
    const samplerA = createToolCacheIntervalSampler(storeA, CATALOG);
    const samplerB = createToolCacheIntervalSampler(storeB, CATALOG);

    const idleA = samplerA.sample();
    const idleB = samplerB.sample();

    const completeIdle = aggregateWorkerToolCacheIntervals({
      windowId: 'interval-idle',
      expectedWorkerIds: ['worker-a', 'worker-b'],
      trustedToolIds: CATALOG,
      samples: [
        { workerId: 'worker-a', windowId: 'interval-idle', metrics: idleA },
        { workerId: 'worker-b', windowId: 'interval-idle', metrics: idleB },
      ],
    });

    expect(completeIdle.status).toBe('complete');
    if (completeIdle.status !== 'complete') throw new Error('Expected complete idle rollup');
    for (const entry of completeIdle.tools) {
      expect(entry.hits).toBe(0);
      expect(entry.misses).toBe(0);
      expect(entry.evictions).toBe(0);
      expect(entry.hitRate).toBeNull();
    }
    expect(completeIdle.gauges.totalRetainedOutputBytes).toBe(0);
    expect(completeIdle.gauges.totalByteBudget).toBe(32);

    const missingWorker = aggregateWorkerToolCacheIntervals({
      windowId: 'interval-idle',
      expectedWorkerIds: ['worker-a', 'worker-b'],
      trustedToolIds: CATALOG,
      samples: [{ workerId: 'worker-a', windowId: 'interval-idle', metrics: idleA }],
    });

    expect(missingWorker).toEqual({
      status: 'incomplete',
      windowId: 'interval-idle',
      expectedWorkerCount: 2,
      reportedWorkerCount: 1,
      missingWorkerCount: 1,
      tools: null,
      gauges: null,
    });
    expect(JSON.stringify(missingWorker)).not.toContain('worker-a');
    expect(JSON.stringify(missingWorker)).not.toContain('worker-b');
  });

  it('tracks eviction under byte budget pressure across independent worker stores', async () => {
    const storeA = new MemoryToolResultStore(8);
    const storeB = new MemoryToolResultStore(8);
    const samplerA = createToolCacheIntervalSampler(storeA, CATALOG);
    const samplerB = createToolCacheIntervalSampler(storeB, CATALOG);

    // Worker A: insert two 4-byte entries, then a third 4-byte entry that evicts the oldest.
    await getOrExecuteToolResult(storeA, makeKey('alpha', '1'), async () => ({
      status: 'succeeded',
      output: payload(4, 1),
    }));
    await getOrExecuteToolResult(storeA, makeKey('beta', '2'), async () => ({
      status: 'succeeded',
      output: payload(4, 2),
    }));
    await getOrExecuteToolResult(storeA, makeKey('silent', '3'), async () => ({
      status: 'succeeded',
      output: payload(4, 3),
    }));

    // Worker B: insert one 8-byte entry, then replace space with another 8-byte entry (evicts alpha).
    await getOrExecuteToolResult(storeB, makeKey('alpha', '4'), async () => ({
      status: 'succeeded',
      output: payload(8, 4),
    }));
    await getOrExecuteToolResult(storeB, makeKey('beta', '5'), async () => ({
      status: 'succeeded',
      output: payload(8, 5),
    }));

    const rollup = aggregateWorkerToolCacheIntervals({
      windowId: 'interval-pressure',
      expectedWorkerIds: ['worker-a', 'worker-b'],
      trustedToolIds: CATALOG,
      samples: [
        { workerId: 'worker-a', windowId: 'interval-pressure', metrics: samplerA.sample() },
        { workerId: 'worker-b', windowId: 'interval-pressure', metrics: samplerB.sample() },
      ],
    });

    expect(rollup.status).toBe('complete');
    if (rollup.status !== 'complete') throw new Error('Expected complete rollup');

    expect(entryByTool(rollup.tools, 'alpha')).toEqual({
      toolId: 'alpha',
      hits: 0,
      misses: 2,
      evictions: 2,
      hitRate: 0,
    });
    expect(entryByTool(rollup.tools, 'beta')).toEqual({
      toolId: 'beta',
      hits: 0,
      misses: 2,
      evictions: 0,
      hitRate: 0,
    });
    expect(entryByTool(rollup.tools, 'silent')).toEqual({
      toolId: 'silent',
      hits: 0,
      misses: 1,
      evictions: 0,
      hitRate: 0,
    });
    expect(rollup.gauges).toEqual({
      totalRetainedOutputBytes: 16,
      totalByteBudget: 16,
      maxRetainedOutputBytes: 8,
      maxByteBudget: 8,
      budgetExceeded: false,
    });
  });

  it('rejects duplicate samples, unexpected workers, and inconsistent windows', () => {
    const store = new MemoryToolResultStore(8);
    const metrics = createToolCacheIntervalSampler(store, CATALOG).sample();

    expect(() =>
      aggregateWorkerToolCacheIntervals({
        windowId: 'interval-1',
        expectedWorkerIds: ['worker-a', 'worker-b'],
        trustedToolIds: CATALOG,
        samples: [
          { workerId: 'worker-a', windowId: 'interval-1', metrics },
          { workerId: 'worker-a', windowId: 'interval-1', metrics },
        ],
      }),
    ).toThrow(TypeError);

    expect(() =>
      aggregateWorkerToolCacheIntervals({
        windowId: 'interval-1',
        expectedWorkerIds: ['worker-a'],
        trustedToolIds: CATALOG,
        samples: [{ workerId: 'worker-rogue', windowId: 'interval-1', metrics }],
      }),
    ).toThrow(TypeError);

    expect(() =>
      aggregateWorkerToolCacheIntervals({
        windowId: 'interval-1',
        expectedWorkerIds: ['worker-a', 'worker-b'],
        trustedToolIds: CATALOG,
        samples: [
          { workerId: 'worker-a', windowId: 'interval-1', metrics },
          { workerId: 'worker-b', windowId: 'interval-2', metrics },
        ],
      }),
    ).toThrow(RangeError);
  });

  it('rejects invalid rosters, invalid catalogs, and mismatched sample catalogs', () => {
    const store = new MemoryToolResultStore(8);
    const metrics = createToolCacheIntervalSampler(store, CATALOG).sample();

    expect(() =>
      aggregateWorkerToolCacheIntervals({
        windowId: 'interval-1',
        expectedWorkerIds: [],
        trustedToolIds: CATALOG,
        samples: [],
      }),
    ).toThrow(RangeError);

    expect(() =>
      aggregateWorkerToolCacheIntervals({
        windowId: 'interval-1',
        expectedWorkerIds: ['worker-a', 'worker-a'],
        trustedToolIds: CATALOG,
        samples: [],
      }),
    ).toThrow(TypeError);

    expect(() =>
      aggregateWorkerToolCacheIntervals({
        windowId: 'interval-1',
        expectedWorkerIds: ['worker-a'],
        trustedToolIds: ['alpha', 'INVALID'],
        samples: [],
      }),
    ).toThrow(TypeError);

    const mismatched: ToolCacheIntervalMetrics = {
      tools: [
        { toolId: 'alpha', hits: 0, misses: 0, evictions: 0, hitRate: null },
        { toolId: 'other', hits: 0, misses: 0, evictions: 0, hitRate: null },
        { toolId: 'silent', hits: 0, misses: 0, evictions: 0, hitRate: null },
      ],
      retainedOutputBytes: 0,
      byteBudget: 8,
    };

    expect(() =>
      aggregateWorkerToolCacheIntervals({
        windowId: 'interval-1',
        expectedWorkerIds: ['worker-a'],
        trustedToolIds: CATALOG,
        samples: [{ workerId: 'worker-a', windowId: 'interval-1', metrics: mismatched }],
      }),
    ).toThrow(RangeError);

    expect(() =>
      aggregateWorkerToolCacheIntervals({
        windowId: 'interval-1',
        expectedWorkerIds: ['worker-a'],
        trustedToolIds: ['alpha', 'beta'],
        samples: [{ workerId: 'worker-a', windowId: 'interval-1', metrics }],
      }),
    ).toThrow(RangeError);
  });

  it('rejects unsafe counter sums, unsafe byte sums, and poisoned negative values', () => {
    const maxSafe = Number.MAX_SAFE_INTEGER;
    const baseMetrics = (hits: number, misses: number, bytes = 0): ToolCacheIntervalMetrics => ({
      tools: [
        { toolId: 'alpha', hits, misses, evictions: 0, hitRate: 0.123 },
        { toolId: 'beta', hits: 0, misses: 0, evictions: 0, hitRate: null },
        { toolId: 'silent', hits: 0, misses: 0, evictions: 0, hitRate: null },
      ],
      retainedOutputBytes: bytes,
      byteBudget: maxSafe,
    });

    const unsafeHitSamples: WorkerToolCacheIntervalSample[] = [
      { workerId: 'worker-a', windowId: 'w1', metrics: baseMetrics(maxSafe, 0) },
      { workerId: 'worker-b', windowId: 'w1', metrics: baseMetrics(1, 0) },
    ];
    expect(() =>
      aggregateWorkerToolCacheIntervals({
        windowId: 'w1',
        expectedWorkerIds: ['worker-a', 'worker-b'],
        trustedToolIds: CATALOG,
        samples: unsafeHitSamples,
      }),
    ).toThrow(RangeError);

    const unsafeLookupSamples: WorkerToolCacheIntervalSample[] = [
      { workerId: 'worker-a', windowId: 'w1', metrics: baseMetrics(maxSafe - 1, 0) },
      { workerId: 'worker-b', windowId: 'w1', metrics: baseMetrics(0, 2) },
    ];
    expect(() =>
      aggregateWorkerToolCacheIntervals({
        windowId: 'w1',
        expectedWorkerIds: ['worker-a', 'worker-b'],
        trustedToolIds: CATALOG,
        samples: unsafeLookupSamples,
      }),
    ).toThrow(RangeError);

    const unsafeBudgetSamples: WorkerToolCacheIntervalSample[] = [
      { workerId: 'worker-a', windowId: 'w1', metrics: baseMetrics(0, 0, 1) },
      { workerId: 'worker-b', windowId: 'w1', metrics: baseMetrics(0, 0, 1) },
    ];
    expect(() =>
      aggregateWorkerToolCacheIntervals({
        windowId: 'w1',
        expectedWorkerIds: ['worker-a', 'worker-b'],
        trustedToolIds: CATALOG,
        samples: unsafeBudgetSamples,
      }),
    ).toThrow(RangeError);

    const negativeSamples: WorkerToolCacheIntervalSample[] = [
      { workerId: 'worker-a', windowId: 'w1', metrics: baseMetrics(-1, 0) },
    ];
    expect(() =>
      aggregateWorkerToolCacheIntervals({
        windowId: 'w1',
        expectedWorkerIds: ['worker-a'],
        trustedToolIds: CATALOG,
        samples: negativeSamples,
      }),
    ).toThrow(RangeError);
  });

  it('flags budgetExceeded if any single worker exceeds its own byte budget', () => {
    const rollup = aggregateWorkerToolCacheIntervals({
      windowId: 'w-over',
      expectedWorkerIds: ['worker-a', 'worker-b'],
      trustedToolIds: CATALOG,
      samples: [
        {
          workerId: 'worker-a',
          windowId: 'w-over',
          metrics: {
            tools: CATALOG.map((toolId) => ({
              toolId,
              hits: 0,
              misses: 0,
              evictions: 0,
              hitRate: null,
            })),
            retainedOutputBytes: 12,
            byteBudget: 10,
          },
        },
        {
          workerId: 'worker-b',
          windowId: 'w-over',
          metrics: {
            tools: CATALOG.map((toolId) => ({
              toolId,
              hits: 0,
              misses: 0,
              evictions: 0,
              hitRate: null,
            })),
            retainedOutputBytes: 0,
            byteBudget: 10,
          },
        },
      ],
    });

    expect(rollup.status).toBe('complete');
    if (rollup.status !== 'complete') throw new Error('Expected complete rollup');
    expect(rollup.gauges.totalRetainedOutputBytes).toBe(12);
    expect(rollup.gauges.totalByteBudget).toBe(20);
    expect(rollup.gauges.budgetExceeded).toBe(true);
  });
});
