import { describe, expect, it } from 'vitest';
import {
  deliverToolCacheReport,
  type ToolCacheReportSink,
} from '../src/tool-cache-report-delivery.js';
import type { ToolCacheReport } from '../src/tool-cache-report.js';
import { MemoryToolResultStore, getOrExecuteToolResult } from '../src/tool-result-cache.js';

const key = (toolId: string, blob = 'a') => ({
  tenantId: 'tenant-a',
  toolId,
  version: '1.0.0',
  configDigest: 'b'.repeat(64),
  blobDigest: blob.repeat(64),
});

const bytes = (value: number, size: number) => new Uint8Array(size).fill(value);

interface DeferredCall {
  readonly report: ToolCacheReport;
  readonly resolve: () => void;
  readonly reject: (reason?: unknown) => void;
}

function createDeferredRecordingSink() {
  const calls: DeferredCall[] = [];
  const sink: ToolCacheReportSink = (report) =>
    new Promise<void>((resolve, reject) => {
      calls.push({ report, resolve, reject });
    });
  return { calls, sink };
}

describe('tool cache report delivery', () => {
  it('delivers an immutable snapshot while hits, misses, and evictions happen in flight', async () => {
    const store = new MemoryToolResultStore(5);
    const catalog = ['alpha', 'beta', 'gamma', 'unused'] as const;
    const assertBound = () => expect(store.bytesUsed).toBeLessThanOrEqual(store.byteBudget);

    // Seed alpha (3 bytes) and beta (2 bytes), then hit alpha so beta is oldest.
    await getOrExecuteToolResult(store, key('alpha'), async () => ({
      status: 'succeeded',
      output: bytes(1, 3),
    }));
    await getOrExecuteToolResult(store, key('beta'), async () => ({
      status: 'succeeded',
      output: bytes(2, 2),
    }));
    await getOrExecuteToolResult(store, key('alpha'), async () => ({
      status: 'succeeded',
      output: bytes(9, 1),
    }));
    assertBound();

    const { calls, sink } = createDeferredRecordingSink();
    const firstDelivery = deliverToolCacheReport(store, catalog, sink);

    expect(calls).toHaveLength(1);
    const firstCall = calls[0]!;
    const firstSnapshot = {
      tools: [
        { toolId: 'alpha', hits: 1, misses: 1, evictions: 0, hitRate: 0.5 },
        { toolId: 'beta', hits: 0, misses: 1, evictions: 0, hitRate: 0 },
        { toolId: 'gamma', hits: 0, misses: 0, evictions: 0, hitRate: null },
        { toolId: 'unused', hits: 0, misses: 0, evictions: 0, hitRate: null },
      ],
      retainedOutputBytes: 5,
      byteBudget: 5,
    };

    expect(firstCall.report).toEqual(firstSnapshot);
    expect(Object.isFrozen(firstCall.report)).toBe(true);
    expect(Object.isFrozen(firstCall.report.tools)).toBe(true);
    for (const row of firstCall.report.tools) {
      expect(Object.isFrozen(row)).toBe(true);
    }

    // Mutate the store while the first delivery is still pending:
    // miss gamma (2 bytes) evicts beta (2 bytes), then hit alpha once, then miss gamma-b (1 byte).
    await getOrExecuteToolResult(store, key('gamma'), async () => ({
      status: 'succeeded',
      output: bytes(3, 2),
    }));
    assertBound();
    const alphaDuringDelivery = await getOrExecuteToolResult(store, key('alpha'), async () => ({
      status: 'succeeded',
      output: bytes(9, 1),
    }));
    expect(alphaDuringDelivery).toEqual({ status: 'succeeded', output: bytes(1, 3) });
    await getOrExecuteToolResult(store, key('gamma', 'c'), async () => ({
      status: 'succeeded',
      output: bytes(4, 1),
    }));
    assertBound();

    // First sample remains unchanged while in flight.
    expect(firstCall.report).toEqual(firstSnapshot);

    firstCall.resolve();
    const firstResult = await firstDelivery;
    expect(firstResult).toEqual({ status: 'delivered', report: firstSnapshot });
    expect(Object.isFrozen(firstResult)).toBe(true);

    // A later sample observes the new hits, misses, and evictions; unused stays null.
    const secondDelivery = deliverToolCacheReport(store, catalog, sink);
    expect(calls).toHaveLength(2);
    const secondCall = calls[1]!;
    const secondSnapshot = {
      tools: [
        { toolId: 'alpha', hits: 2, misses: 1, evictions: 0, hitRate: 2 / 3 },
        { toolId: 'beta', hits: 0, misses: 1, evictions: 1, hitRate: 0 },
        { toolId: 'gamma', hits: 0, misses: 2, evictions: 1, hitRate: 0 },
        { toolId: 'unused', hits: 0, misses: 0, evictions: 0, hitRate: null },
      ],
      retainedOutputBytes: 4,
      byteBudget: 5,
    };

    expect(secondCall.report).toEqual(secondSnapshot);
    secondCall.resolve();
    const secondResult = await secondDelivery;
    expect(secondResult).toEqual({ status: 'delivered', report: secondSnapshot });
  });

  it('reports sink rejection without exposing exception text or affecting cached results', async () => {
    const store = new MemoryToolResultStore(4);
    await getOrExecuteToolResult(store, key('alpha'), async () => ({
      status: 'succeeded',
      output: bytes(7, 4),
    }));

    const { calls, sink } = createDeferredRecordingSink();
    const delivery = deliverToolCacheReport(store, ['alpha', 'unused'], sink);
    expect(calls).toHaveLength(1);

    const secretMessage = 'secret-sink-error-token';
    calls[0]!.reject(new Error(secretMessage));

    const result = await delivery;
    expect(result).toEqual({
      status: 'failed',
      reason: 'sink_rejected',
      report: {
        tools: [
          { toolId: 'alpha', hits: 0, misses: 1, evictions: 0, hitRate: 0 },
          { toolId: 'unused', hits: 0, misses: 0, evictions: 0, hitRate: null },
        ],
        retainedOutputBytes: 4,
        byteBudget: 4,
      },
    });
    expect(JSON.stringify(result)).not.toContain(secretMessage);
    expect(Object.isFrozen(result)).toBe(true);

    // Cached bytes remain intact and retrievable after sink failure.
    const cached = store.get(key('alpha'));
    expect(cached).toEqual(bytes(7, 4));
    expect(store.metrics('alpha')).toEqual({ hits: 1, misses: 1, evictions: 0 });
  });

  it('reports synchronous sink throws without exposing exception text', async () => {
    const store = new MemoryToolResultStore(4);
    const secretMessage = 'sync-secret-sink-failure';
    const throwingSink: ToolCacheReportSink = () => {
      throw new Error(secretMessage);
    };

    const result = await deliverToolCacheReport(store, ['alpha'], throwingSink);
    expect(result.status).toBe('failed');
    if (result.status === 'failed') {
      expect(result.reason).toBe('sink_rejected');
    }
    expect(JSON.stringify(result)).not.toContain(secretMessage);
  });

  it('never calls the sink for invalid catalog input', async () => {
    const store = new MemoryToolResultStore(1);
    const { calls, sink } = createDeferredRecordingSink();

    await expect(
      deliverToolCacheReport(
        store,
        Array.from({ length: 129 }, (_, index) => `tool-${index}`),
        sink,
      ),
    ).rejects.toThrow(RangeError);
    await expect(deliverToolCacheReport(store, ['not valid'], sink)).rejects.toThrow(TypeError);
    await expect(deliverToolCacheReport(store, ['alpha', 'alpha'], sink)).rejects.toThrow(
      TypeError,
    );
    await expect(
      deliverToolCacheReport(store, 'alpha' as unknown as readonly string[], sink),
    ).rejects.toThrow(RangeError);

    expect(calls).toHaveLength(0);
  });

  it('rejects a non-function sink', async () => {
    const store = new MemoryToolResultStore(1);
    await expect(
      deliverToolCacheReport(store, ['alpha'], null as unknown as ToolCacheReportSink),
    ).rejects.toThrow(TypeError);
  });
});
