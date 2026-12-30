import { describe, expect, it } from 'vitest';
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

describe('tool cache report', () => {
  it('projects mixed workloads and point-in-time byte and counter snapshots', async () => {
    const store = new MemoryToolResultStore(5);
    const assertBound = () => expect(store.bytesUsed).toBeLessThanOrEqual(store.byteBudget);

    await getOrExecuteToolResult(store, key('alpha'), async () => ({
      status: 'succeeded',
      output: bytes(3),
    }));
    assertBound();
    await getOrExecuteToolResult(store, key('beta'), async () => ({
      status: 'succeeded',
      output: bytes(2),
    }));
    assertBound();
    await getOrExecuteToolResult(store, key('alpha'), async () => ({
      status: 'succeeded',
      output: bytes(1),
    }));
    assertBound();

    // A hit changes recency, leaving beta as the oldest entry.
    await getOrExecuteToolResult(store, key('alpha'), async () => ({
      status: 'succeeded',
      output: bytes(1),
    }));
    assertBound();
    const gammaResult = await getOrExecuteToolResult(store, key('gamma'), async () => ({
      status: 'succeeded',
      output: bytes(2),
    }));
    expect(gammaResult.status).toBe('succeeded');
    assertBound();

    await getOrExecuteToolResult(store, key('delta'), async () => ({
      status: 'failed',
    }));
    assertBound();
    await getOrExecuteToolResult(store, key('delta', 'c'), async () => ({
      status: 'succeeded',
      output: bytes(6),
    }));
    assertBound();

    const first = getOrExecuteToolResult(store, key('epsilon'), async () => ({
      status: 'succeeded' as const,
      output: bytes(1),
    }));
    const second = getOrExecuteToolResult(store, key('epsilon'), async () => ({
      status: 'succeeded' as const,
      output: bytes(2),
    }));
    await Promise.all([first, second]);
    assertBound();

    const report = createToolCacheReport(store, [
      'alpha',
      'beta',
      'gamma',
      'delta',
      'epsilon',
      'unused',
    ]);
    expect(report).toEqual({
      tools: [
        { toolId: 'alpha', hits: 2, misses: 1, evictions: 1, hitRate: 2 / 3 },
        { toolId: 'beta', hits: 0, misses: 1, evictions: 1, hitRate: 0 },
        { toolId: 'gamma', hits: 0, misses: 1, evictions: 0, hitRate: 0 },
        { toolId: 'delta', hits: 0, misses: 2, evictions: 0, hitRate: 0 },
        { toolId: 'epsilon', hits: 0, misses: 2, evictions: 0, hitRate: 0 },
        { toolId: 'unused', hits: 0, misses: 0, evictions: 0, hitRate: null },
      ],
      retainedOutputBytes: 4,
      byteBudget: 5,
    });

    await getOrExecuteToolResult(store, key('alpha'), async () => ({
      status: 'succeeded',
      output: bytes(2),
    }));
    assertBound();
    expect(report.retainedOutputBytes).toBe(4);
    expect(report.tools[0]?.hits).toBe(2);
    expect(Object.isFrozen(report)).toBe(true);
    expect(Object.isFrozen(report.tools)).toBe(true);
    expect(Object.isFrozen(report.tools[0])).toBe(true);
  });

  it('rejects unbounded, malformed, and duplicate tool ID lists', () => {
    const store = new MemoryToolResultStore(1);
    expect(() =>
      createToolCacheReport(
        store,
        Array.from({ length: 129 }, () => 'tool'),
      ),
    ).toThrow(RangeError);
    expect(() => createToolCacheReport(store, ['not valid'])).toThrow(TypeError);
    expect(() => createToolCacheReport(store, ['alpha', 'alpha'])).toThrow(TypeError);
  });
});
