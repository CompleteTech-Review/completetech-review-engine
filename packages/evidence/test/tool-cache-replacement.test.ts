import { describe, expect, it, vi } from 'vitest';
import { MemoryToolResultStore, getOrExecuteToolResult } from '../src/tool-result-cache.js';

const key = {
  tenantId: 'tenant-a',
  toolId: 'runner',
  version: '1.0.0',
  configDigest: 'a'.repeat(64),
  blobDigest: 'b'.repeat(64),
};
const bytes = (length: number, byte: number) => new Uint8Array(length).fill(byte);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('tool cache replacement and eviction', () => {
  it('keeps the earlier value when a later concurrent completion exceeds the budget', async () => {
    const store = new MemoryToolResultStore(10);
    const first = deferred<{ status: 'succeeded'; output: Uint8Array }>();
    const second = deferred<{ status: 'succeeded'; output: Uint8Array }>();
    const pendingFirst = getOrExecuteToolResult(store, key, () => first.promise);
    const pendingSecond = getOrExecuteToolResult(store, key, () => second.promise);

    first.resolve({ status: 'succeeded', output: bytes(4, 5) });
    await expect(pendingFirst).resolves.toEqual({ status: 'succeeded', output: bytes(4, 5) });
    second.resolve({ status: 'succeeded', output: bytes(11, 6) });
    await expect(pendingSecond).resolves.toEqual({ status: 'succeeded', output: bytes(11, 6) });

    expect(store.bytesUsed).toBe(4);
    expect(store.get(key)).toEqual(bytes(4, 5));
  });

  it('accounts for concurrent same-key completions, replacements and attributed evictions', async () => {
    const store = new MemoryToolResultStore(10);
    const auditKey = { ...key, tenantId: 'tenant-b', toolId: 'audit' };
    const scanOneKey = { ...key, tenantId: 'tenant-c', toolId: 'scan' };
    const scanTwoKey = { ...key, tenantId: 'tenant-d', toolId: 'scan' };
    expect(store.put(auditKey, bytes(3, 2))).toBe(true);
    expect(store.put(scanOneKey, bytes(2, 3))).toBe(true);
    expect(store.put(scanTwoKey, bytes(2, 4))).toBe(true);
    expect(store.bytesUsed).toBe(7);

    const first = deferred<{ status: 'succeeded'; output: Uint8Array }>();
    const second = deferred<{ status: 'succeeded'; output: Uint8Array }>();
    const executeFirst = vi.fn(() => first.promise);
    const executeSecond = vi.fn(() => second.promise);
    const pendingFirst = getOrExecuteToolResult(store, key, executeFirst);
    const pendingSecond = getOrExecuteToolResult(store, key, executeSecond);
    expect(executeFirst).toHaveBeenCalledOnce();
    expect(executeSecond).toHaveBeenCalledOnce();
    expect(store.bytesUsed).toBe(7);

    first.resolve({ status: 'succeeded', output: bytes(4, 5) });
    expect(await pendingFirst).toEqual({ status: 'succeeded', output: bytes(4, 5) });
    expect(store.bytesUsed).toBe(8);
    expect(store.get(auditKey)).toBeUndefined();
    expect(store.metrics('audit').evictions).toBe(1);
    expect(store.metrics('runner').evictions).toBe(0);
    expect(store.metrics('scan').evictions).toBe(0);

    second.resolve({ status: 'succeeded', output: bytes(9, 6) });
    expect(await pendingSecond).toEqual({ status: 'succeeded', output: bytes(9, 6) });
    expect(store.bytesUsed).toBe(9);
    expect(store.get(scanOneKey)).toBeUndefined();
    expect(store.get(scanTwoKey)).toBeUndefined();
    expect(store.metrics('scan').evictions).toBe(2);
    expect(store.metrics('runner').evictions).toBe(0);

    expect(store.put(key, bytes(5, 7))).toBe(true);
    expect(store.bytesUsed).toBe(5);
    expect(store.metrics('runner').evictions).toBe(0);

    const exactFitKey = { ...key, tenantId: 'tenant-e', toolId: 'report' };
    expect(store.put(exactFitKey, bytes(5, 8))).toBe(true);
    expect(store.bytesUsed).toBe(store.byteBudget);
    expect(store.get(key)).toEqual(bytes(5, 7));
    expect(store.get(exactFitKey)).toEqual(bytes(5, 8));

    expect(store.put(key, bytes(11, 9))).toBe(false);
    expect(store.bytesUsed).toBe(store.byteBudget);
    expect(store.get(key)).toEqual(bytes(5, 7));
    expect(store.metrics('runner').evictions).toBe(0);
    expect(store.metrics('report').evictions).toBe(0);

    const executeHit = vi.fn(async () => ({ status: 'succeeded' as const, output: bytes(1, 0) }));
    expect(await getOrExecuteToolResult(store, key, executeHit)).toEqual({
      status: 'succeeded',
      output: bytes(5, 7),
    });
    expect(executeHit).not.toHaveBeenCalled();
  });
});
