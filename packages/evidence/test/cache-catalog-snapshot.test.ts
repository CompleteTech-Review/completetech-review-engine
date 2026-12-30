import { describe, expect, it, vi } from 'vitest';
import {
  deliverToolCacheReport,
  type ToolCacheReportSink,
} from '../src/tool-cache-report-delivery.js';
import { createToolCacheReport } from '../src/tool-cache-report.js';
import { MemoryToolResultStore, getOrExecuteToolResult } from '../src/tool-result-cache.js';

const key = (toolId: string, blob = 'a') => ({
  tenantId: 'tenant-a',
  toolId,
  version: '1.0.0',
  configDigest: 'b'.repeat(64),
  blobDigest: blob.repeat(64),
});

const bytes = (size: number) => new Uint8Array(size);

describe('cache catalog snapshot', () => {
  it('reads an index accessor only once and uses the verified value for metrics lookup', async () => {
    const store = new MemoryToolResultStore(8);
    await getOrExecuteToolResult(store, key('alpha'), async () => ({
      status: 'succeeded',
      output: bytes(3),
    }));
    await getOrExecuteToolResult(store, key('alpha'), async () => ({
      status: 'succeeded',
      output: bytes(3),
    }));

    let reads = 0;
    const catalog = ['placeholder', 'unused'];
    Object.defineProperty(catalog, 0, {
      enumerable: true,
      configurable: true,
      get() {
        reads += 1;
        return reads === 1 ? 'alpha' : 'INVALID TOOL ID';
      },
    });

    const report = createToolCacheReport(store, catalog);

    expect(reads).toBe(1);
    expect(report).toEqual({
      tools: [
        { toolId: 'alpha', hits: 1, misses: 1, evictions: 0, hitRate: 0.5 },
        { toolId: 'unused', hits: 0, misses: 0, evictions: 0, hitRate: null },
      ],
      retainedOutputBytes: 3,
      byteBudget: 8,
    });
    expect(Object.isFrozen(report)).toBe(true);
    expect(Object.isFrozen(report.tools)).toBe(true);
    expect(Object.isFrozen(report.tools[0])).toBe(true);
    expect(Object.isFrozen(report.tools[1])).toBe(true);
  });

  it('ignores caller catalog mutations performed during the first metrics call', async () => {
    const store = new MemoryToolResultStore(8);
    await getOrExecuteToolResult(store, key('alpha'), async () => ({
      status: 'succeeded',
      output: bytes(2),
    }));
    await getOrExecuteToolResult(store, key('beta'), async () => ({
      status: 'succeeded',
      output: bytes(3),
    }));
    await getOrExecuteToolResult(store, key('alpha'), async () => ({
      status: 'succeeded',
      output: bytes(2),
    }));

    const catalog = ['alpha', 'beta', 'unused'];
    const originalMetrics = store.metrics.bind(store);
    let mutated = false;
    const metricsSpy = vi.spyOn(store, 'metrics').mockImplementation((toolId) => {
      if (!mutated) {
        mutated = true;
        catalog[1] = 'not valid';
        catalog[2] = 'alpha';
        catalog.push('extra');
      }
      return originalMetrics(toolId);
    });

    const report = createToolCacheReport(store, catalog);

    expect(metricsSpy.mock.calls.map(([toolId]) => toolId)).toEqual(['alpha', 'beta', 'unused']);
    expect(report).toEqual({
      tools: [
        { toolId: 'alpha', hits: 1, misses: 1, evictions: 0, hitRate: 0.5 },
        { toolId: 'beta', hits: 0, misses: 1, evictions: 0, hitRate: 0 },
        { toolId: 'unused', hits: 0, misses: 0, evictions: 0, hitRate: null },
      ],
      retainedOutputBytes: 5,
      byteBudget: 8,
    });
  });

  it('rejects sparse arrays and duplicate IDs', () => {
    const store = new MemoryToolResultStore(4);
    const sparse: string[] = [];
    sparse[0] = 'alpha';
    sparse[2] = 'beta';

    expect(() => createToolCacheReport(store, sparse)).toThrow(TypeError);
    expect(() => createToolCacheReport(store, new Array<string>(1))).toThrow(TypeError);
    expect(() => createToolCacheReport(store, ['alpha', 'beta', 'alpha'])).toThrow(TypeError);
  });

  it('rejects non-primitive string entries before lookup', () => {
    const store = new MemoryToolResultStore(4);
    const metricsSpy = vi.spyOn(store, 'metrics');
    const boxed = new String('alpha') as unknown as string;

    expect(() => createToolCacheReport(store, [boxed])).toThrow(TypeError);
    expect(metricsSpy).not.toHaveBeenCalled();
  });

  it('rejects invalid catalogs in deliverToolCacheReport without calling the sink', async () => {
    const store = new MemoryToolResultStore(4);
    const sink = vi.fn<ToolCacheReportSink>(async () => {});

    const sparse: string[] = [];
    sparse[0] = 'alpha';
    sparse[2] = 'beta';

    const boxed = new String('alpha') as unknown as string;

    await expect(deliverToolCacheReport(store, sparse, sink)).rejects.toThrow(TypeError);
    await expect(deliverToolCacheReport(store, ['alpha', 'alpha'], sink)).rejects.toThrow(
      TypeError,
    );
    await expect(deliverToolCacheReport(store, [boxed], sink)).rejects.toThrow(TypeError);
    await expect(deliverToolCacheReport(store, ['not valid'], sink)).rejects.toThrow(TypeError);
    await expect(
      deliverToolCacheReport(
        store,
        Array.from({ length: 129 }, (_, index) => `tool-${index}`),
        sink,
      ),
    ).rejects.toThrow(RangeError);
    await expect(
      deliverToolCacheReport(store, 'alpha' as unknown as readonly string[], sink),
    ).rejects.toThrow(RangeError);

    expect(sink).not.toHaveBeenCalled();
  });

  it('delivers verified catalog order with null hit rates for unused tools', async () => {
    const store = new MemoryToolResultStore(6);
    await getOrExecuteToolResult(store, key('first'), async () => ({
      status: 'succeeded',
      output: bytes(4),
    }));
    await getOrExecuteToolResult(store, key('first'), async () => ({
      status: 'succeeded',
      output: bytes(4),
    }));

    const catalog = ['first', 'unused', 'also-unused'];
    let reads = 0;
    Object.defineProperty(catalog, 0, {
      enumerable: true,
      configurable: true,
      get() {
        reads += 1;
        return reads === 1 ? 'first' : 'unused';
      },
    });

    const sink = vi.fn<ToolCacheReportSink>(async () => {});
    const result = await deliverToolCacheReport(store, catalog, sink);

    expect(reads).toBe(1);
    expect(sink).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      status: 'delivered',
      report: {
        tools: [
          { toolId: 'first', hits: 1, misses: 1, evictions: 0, hitRate: 0.5 },
          { toolId: 'unused', hits: 0, misses: 0, evictions: 0, hitRate: null },
          { toolId: 'also-unused', hits: 0, misses: 0, evictions: 0, hitRate: null },
        ],
        retainedOutputBytes: 4,
        byteBudget: 6,
      },
    });
    expect(sink).toHaveBeenCalledWith(result.report);
  });
});
