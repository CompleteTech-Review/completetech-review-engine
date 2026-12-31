import { describe, expect, it, vi } from 'vitest';
import { createToolCacheIntervalSampler } from '../src/cache-interval-metrics.js';
import { MemoryToolResultStore, getOrExecuteToolResult } from '../src/tool-result-cache.js';

const key = (toolId: string, blob = 'a', tenantId = 'tenant-a') => ({
  tenantId,
  toolId,
  version: '1.0.0',
  configDigest: 'b'.repeat(64),
  blobDigest: blob.repeat(64),
});
const bytes = (size: number) => new Uint8Array(size);

describe('cache interval metrics', () => {
  it('computes a high-hit interval after cold misses and keeps byte fields point-in-time', async () => {
    const store = new MemoryToolResultStore(8);
    const catalog = ['alpha', 'beta'];
    const sampler = createToolCacheIntervalSampler(store, catalog);

    // Cold misses for alpha and beta before the measured interval.
    await getOrExecuteToolResult(store, key('alpha', 'a'), async () => ({
      status: 'succeeded',
      output: bytes(3),
    }));
    await getOrExecuteToolResult(store, key('beta', 'b'), async () => ({
      status: 'succeeded',
      output: bytes(2),
    }));
    const cold = sampler.sample();
    expect(cold).toEqual({
      tools: [
        { toolId: 'alpha', hits: 0, misses: 1, evictions: 0, hitRate: 0 },
        { toolId: 'beta', hits: 0, misses: 1, evictions: 0, hitRate: 0 },
      ],
      retainedOutputBytes: 5,
      byteBudget: 8,
    });

    // High-hit interval for alpha: 3 hits, 0 misses. Beta stays idle.
    for (let i = 0; i < 3; i += 1) {
      await getOrExecuteToolResult(store, key('alpha', 'a'), async () => ({
        status: 'succeeded',
        output: bytes(3),
      }));
    }
    const warm = sampler.sample();
    expect(warm).toEqual({
      tools: [
        { toolId: 'alpha', hits: 3, misses: 0, evictions: 0, hitRate: 1 },
        { toolId: 'beta', hits: 0, misses: 0, evictions: 0, hitRate: null },
      ],
      retainedOutputBytes: 5,
      byteBudget: 8,
    });
  });

  it('tracks independent tools and keeps earlier samples immutable across later samples', async () => {
    const store = new MemoryToolResultStore(10);
    const catalog = ['alpha', 'beta', 'idle'];
    const sampler = createToolCacheIntervalSampler(store, catalog);

    // Mutating the caller's array after construction cannot change the fixed catalog.
    catalog.push('injected');
    catalog[0] = 'tampered';

    await getOrExecuteToolResult(store, key('alpha', 'a'), async () => ({
      status: 'succeeded',
      output: bytes(2),
    }));
    await getOrExecuteToolResult(store, key('alpha', 'a'), async () => ({
      status: 'succeeded',
      output: bytes(2),
    }));
    await getOrExecuteToolResult(store, key('beta', 'b'), async () => ({
      status: 'succeeded',
      output: bytes(3),
    }));
    await getOrExecuteToolResult(store, key('injected', 'c'), async () => ({
      status: 'succeeded',
      output: bytes(1),
    }));

    const first = sampler.sample();
    expect(first).toEqual({
      tools: [
        { toolId: 'alpha', hits: 1, misses: 1, evictions: 0, hitRate: 0.5 },
        { toolId: 'beta', hits: 0, misses: 1, evictions: 0, hitRate: 0 },
        { toolId: 'idle', hits: 0, misses: 0, evictions: 0, hitRate: null },
      ],
      retainedOutputBytes: 6,
      byteBudget: 10,
    });
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.tools)).toBe(true);
    expect(Object.isFrozen(first.tools[0])).toBe(true);

    // A second interval only sees beta hits and never changes the first result.
    await getOrExecuteToolResult(store, key('beta', 'b'), async () => ({
      status: 'succeeded',
      output: bytes(3),
    }));
    await getOrExecuteToolResult(store, key('beta', 'd'), async () => ({
      status: 'succeeded',
      output: bytes(2),
    }));
    const second = sampler.sample();

    expect(second).toEqual({
      tools: [
        { toolId: 'alpha', hits: 0, misses: 0, evictions: 0, hitRate: null },
        { toolId: 'beta', hits: 1, misses: 1, evictions: 0, hitRate: 0.5 },
        { toolId: 'idle', hits: 0, misses: 0, evictions: 0, hitRate: null },
      ],
      retainedOutputBytes: 8,
      byteBudget: 10,
    });
    expect(first).toEqual({
      tools: [
        { toolId: 'alpha', hits: 1, misses: 1, evictions: 0, hitRate: 0.5 },
        { toolId: 'beta', hits: 0, misses: 1, evictions: 0, hitRate: 0 },
        { toolId: 'idle', hits: 0, misses: 0, evictions: 0, hitRate: null },
      ],
      retainedOutputBytes: 6,
      byteBudget: 10,
    });
  });

  it('records an eviction with no lookup for the victim as null hitRate', async () => {
    const store = new MemoryToolResultStore(4);
    const sampler = createToolCacheIntervalSampler(store, ['victim', 'evictor']);

    // Populate victim before the interval begins.
    await getOrExecuteToolResult(store, key('victim', 'a'), async () => ({
      status: 'succeeded',
      output: bytes(3),
    }));
    const baseline = sampler.sample();
    expect(baseline).toEqual({
      tools: [
        { toolId: 'victim', hits: 0, misses: 1, evictions: 0, hitRate: 0 },
        { toolId: 'evictor', hits: 0, misses: 0, evictions: 0, hitRate: null },
      ],
      retainedOutputBytes: 3,
      byteBudget: 4,
    });

    // Evict victim by inserting an entry for evictor, with zero lookups for victim.
    await getOrExecuteToolResult(store, key('evictor', 'b'), async () => ({
      status: 'succeeded',
      output: bytes(2),
    }));
    const interval = sampler.sample();
    expect(interval).toEqual({
      tools: [
        { toolId: 'victim', hits: 0, misses: 0, evictions: 1, hitRate: null },
        { toolId: 'evictor', hits: 0, misses: 1, evictions: 0, hitRate: 0 },
      ],
      retainedOutputBytes: 2,
      byteBudget: 4,
    });
  });

  it('returns zero deltas and null hitRate for empty intervals', async () => {
    const store = new MemoryToolResultStore(4);
    const sampler = createToolCacheIntervalSampler(store, ['alpha']);

    await getOrExecuteToolResult(store, key('alpha', 'a'), async () => ({
      status: 'succeeded',
      output: bytes(2),
    }));
    sampler.sample();

    const empty = sampler.sample();
    expect(empty).toEqual({
      tools: [{ toolId: 'alpha', hits: 0, misses: 0, evictions: 0, hitRate: null }],
      retainedOutputBytes: 2,
      byteBudget: 4,
    });
  });

  it('does not expose cache keys, tenant IDs, digests, or raw output bytes', async () => {
    const store = new MemoryToolResultStore(8);
    const secretTenant = 'tenant-secret';
    const sampler = createToolCacheIntervalSampler(store, ['alpha']);

    await getOrExecuteToolResult(store, key('alpha', 'f', secretTenant), async () => ({
      status: 'succeeded',
      output: new TextEncoder().encode('raw-out'),
    }));

    const interval = sampler.sample();
    expect(Object.keys(interval).sort()).toEqual(['byteBudget', 'retainedOutputBytes', 'tools']);
    expect(Object.keys(interval.tools[0]!).sort()).toEqual([
      'evictions',
      'hitRate',
      'hits',
      'misses',
      'toolId',
    ]);
    const serialized = JSON.stringify(interval);
    expect(serialized).not.toContain(secretTenant);
    expect(serialized).not.toContain('f'.repeat(64));
    expect(serialized).not.toContain('b'.repeat(64));
    expect(serialized).not.toContain('1.0.0');
    expect(serialized).not.toContain('raw-out');
  });

  it('refuses invalid trusted tool catalogs on creation', () => {
    const store = new MemoryToolResultStore(4);
    expect(() =>
      createToolCacheIntervalSampler(
        store,
        Array.from({ length: 129 }, () => 'tool'),
      ),
    ).toThrow(RangeError);
    expect(() => createToolCacheIntervalSampler(store, ['not valid'])).toThrow(TypeError);
    expect(() => createToolCacheIntervalSampler(store, ['alpha', 'alpha'])).toThrow(TypeError);
  });

  it('refuses counter regression without advancing the baseline', async () => {
    const store = new MemoryToolResultStore(8);
    await getOrExecuteToolResult(store, key('alpha', 'a'), async () => ({
      status: 'succeeded',
      output: bytes(2),
    }));
    await getOrExecuteToolResult(store, key('alpha', 'a'), async () => ({
      status: 'succeeded',
      output: bytes(2),
    }));
    const sampler = createToolCacheIntervalSampler(store, ['alpha']);

    const spy = vi.spyOn(store, 'metrics').mockReturnValueOnce({
      hits: 0,
      misses: 1,
      evictions: 0,
    });
    expect(() => sampler.sample()).toThrow(RangeError);
    spy.mockRestore();

    // Baseline was not corrupted by the refused sample.
    await getOrExecuteToolResult(store, key('alpha', 'a'), async () => ({
      status: 'succeeded',
      output: bytes(2),
    }));
    expect(sampler.sample()).toEqual({
      tools: [{ toolId: 'alpha', hits: 1, misses: 0, evictions: 0, hitRate: 1 }],
      retainedOutputBytes: 2,
      byteBudget: 8,
    });
  });

  it('refuses unsafe or non-integer counter arithmetic without advancing the baseline', () => {
    const store = new MemoryToolResultStore(8);
    const sampler = createToolCacheIntervalSampler(store, ['alpha']);

    const spy = vi.spyOn(store, 'metrics');
    spy.mockReturnValueOnce({ hits: Number.MAX_SAFE_INTEGER + 1, misses: 0, evictions: 0 });
    expect(() => sampler.sample()).toThrow(RangeError);

    spy.mockReturnValueOnce({
      hits: Number.MAX_SAFE_INTEGER,
      misses: 1,
      evictions: 0,
    });
    expect(() => sampler.sample()).toThrow(RangeError);

    spy.mockReturnValueOnce({ hits: Number.NaN, misses: 0, evictions: 0 });
    expect(() => sampler.sample()).toThrow(RangeError);

    spy.mockReturnValueOnce({ hits: -1, misses: 0, evictions: 0 });
    expect(() => sampler.sample()).toThrow(RangeError);

    spy.mockRestore();

    expect(sampler.sample()).toEqual({
      tools: [{ toolId: 'alpha', hits: 0, misses: 0, evictions: 0, hitRate: null }],
      retainedOutputBytes: 0,
      byteBudget: 8,
    });
  });

  it('refuses non-safe-integer byte accounting from the store', () => {
    const store = new MemoryToolResultStore(8);
    const sampler = createToolCacheIntervalSampler(store, ['alpha']);

    const spy = vi
      .spyOn(store, 'bytesUsed', 'get')
      .mockReturnValueOnce(Number.MAX_SAFE_INTEGER + 1);
    expect(() => sampler.sample()).toThrow(RangeError);
    spy.mockRestore();

    expect(sampler.sample()).toEqual({
      tools: [{ toolId: 'alpha', hits: 0, misses: 0, evictions: 0, hitRate: null }],
      retainedOutputBytes: 0,
      byteBudget: 8,
    });
  });
});
