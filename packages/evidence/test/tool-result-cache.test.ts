import { describe, expect, it, vi } from 'vitest';
import { MemoryToolResultStore, getOrExecuteToolResult } from '../src/tool-result-cache.js';

const key = {
  tenantId: 'tenant-a',
  toolId: 'lint',
  version: '1.0.0',
  configDigest: 'a'.repeat(64),
  blobDigest: 'b'.repeat(64),
};
const bytes = (s: string) => new TextEncoder().encode(s);

describe('tool result cache', () => {
  it('isolates every key dimension and skips execution on a hit', async () => {
    const store = new MemoryToolResultStore(20);
    const execute = vi.fn(async () => ({ status: 'succeeded' as const, output: bytes('ok') }));
    await getOrExecuteToolResult(store, key, execute);
    await getOrExecuteToolResult(store, key, execute);
    expect(execute).toHaveBeenCalledTimes(1);
    for (const change of [
      { tenantId: 'tenant-b' },
      { toolId: 'other' },
      { version: '1.0.1' },
      { configDigest: 'c'.repeat(64) },
      { blobDigest: 'd'.repeat(64) },
    ]) {
      expect(store.get({ ...key, ...change })).toBeUndefined();
    }
    expect(store.metrics('lint')).toEqual({ hits: 1, misses: 5, evictions: 0 });
    expect(store.metrics('other')).toEqual({ hits: 0, misses: 1, evictions: 0 });
  });

  it('keeps concurrent tenant results separate through hits and failed executions', async () => {
    const store = new MemoryToolResultStore(32);
    const other = { ...key, tenantId: 'tenant-b' };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const runA = vi.fn(async () => {
      await gate;
      return { status: 'succeeded' as const, output: bytes('a') };
    });
    const runB = vi.fn(async () => {
      await gate;
      return { status: 'succeeded' as const, output: bytes('b') };
    });
    const pendingA = getOrExecuteToolResult(store, key, runA);
    const pendingB = getOrExecuteToolResult(store, other, runB);
    release();
    expect(await pendingA).toEqual({ status: 'succeeded', output: bytes('a') });
    expect(await pendingB).toEqual({ status: 'succeeded', output: bytes('b') });
    expect(await getOrExecuteToolResult(store, key, runA)).toEqual({
      status: 'succeeded',
      output: bytes('a'),
    });
    expect(await getOrExecuteToolResult(store, other, runB)).toEqual({
      status: 'succeeded',
      output: bytes('b'),
    });
    expect(runA).toHaveBeenCalledTimes(1);
    expect(runB).toHaveBeenCalledTimes(1);
    const third = { ...key, tenantId: 'tenant-c' };
    expect(await getOrExecuteToolResult(store, third, async () => ({ status: 'failed' }))).toEqual({
      status: 'failed',
    });
    expect(store.get(third)).toBeUndefined();
    expect(store.get(key)).toEqual(bytes('a'));
    expect(store.get(other)).toEqual(bytes('b'));
  });

  it('enforces byte capacity and evicts least recently used deterministically', () => {
    const store = new MemoryToolResultStore(4);
    const b = { ...key, blobDigest: 'c'.repeat(64) };
    const c = { ...key, blobDigest: 'd'.repeat(64) };
    expect(store.put(key, bytes('aa'))).toBe(true);
    expect(store.put(b, bytes('bb'))).toBe(true);
    expect(store.get(key)).toEqual(bytes('aa'));
    expect(store.put(c, bytes('cc'))).toBe(true);
    expect(store.get(b)).toBeUndefined();
    expect(store.get(key)).toEqual(bytes('aa'));
    expect(store.get(c)).toEqual(bytes('cc'));
    expect(store.metrics('lint').evictions).toBe(1);
    expect(store.bytesUsed).toBe(4);
  });

  it('does not retain failure, oversized or empty output, or evict on refusal', async () => {
    const store = new MemoryToolResultStore(2);
    store.put(key, bytes('ok'));
    const other = { ...key, blobDigest: 'c'.repeat(64) };
    expect(store.put(other, bytes('big'))).toBe(false);
    expect(store.put(other, bytes(''))).toBe(false);
    await getOrExecuteToolResult(store, other, async () => ({ status: 'failed' }));
    await expect(
      getOrExecuteToolResult(store, other, async () => {
        throw new Error('failure');
      }),
    ).rejects.toThrow('failure');
    expect(store.get(other)).toBeUndefined();
    expect(store.get(key)).toEqual(bytes('ok'));
    expect(store.metrics('lint').evictions).toBe(0);
  });

  it('copies values and safely handles concurrent independent misses', async () => {
    const store = new MemoryToolResultStore(4);
    const input = bytes('ok');
    const result = await Promise.all(
      Array.from({ length: 5 }, () =>
        getOrExecuteToolResult(store, key, async () => ({ status: 'succeeded', output: input })),
      ),
    );
    input[0] = 0;
    if (result[0]?.status === 'succeeded') result[0].output[0] = 0;
    const cached = store.get(key)!;
    expect(cached).toEqual(bytes('ok'));
    cached[0] = 0;
    expect(store.get(key)).toEqual(bytes('ok'));
    expect(store.bytesUsed).toBe(2);
  });

  it('rejects malformed keys and budgets without invoking execution or changing counters', async () => {
    expect(() => new MemoryToolResultStore(-1)).toThrow();
    const store = new MemoryToolResultStore(10);
    const execute = vi.fn();
    await expect(
      getOrExecuteToolResult(store, { ...key, configDigest: 'bad' }, execute),
    ).rejects.toThrow();
    expect(execute).not.toHaveBeenCalled();
    expect(store.metrics('lint')).toEqual({ hits: 0, misses: 0, evictions: 0 });
    expect(store.bytesUsed).toBe(0);
  });
});
