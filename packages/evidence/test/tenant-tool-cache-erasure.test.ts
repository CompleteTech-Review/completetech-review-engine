import { describe, expect, it, vi } from 'vitest';
import { createCachedToolPackExecutor } from '../src/cached-pack-executor.js';
import { MemoryToolResultStore, getOrExecuteToolResult } from '../src/tool-result-cache.js';
import type { ToolPackExecution, ToolPackPorts } from '../src/tool-pack-runner.js';

const digest = 'a'.repeat(64);
const key = (tenantId: string, toolId = 'lint', configDigest = digest) => ({
  tenantId,
  toolId,
  version: '1.0.0',
  configDigest,
  blobDigest: 'b'.repeat(64),
});
const bytes = (value: string) => new TextEncoder().encode(value);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

describe('tenant tool cache erasure', () => {
  it('erases all tenant dimensions, preserves other tenants and reports aggregate counts', () => {
    const store = new MemoryToolResultStore(20);
    const a = key('tenant-a');
    const aOther = key('tenant-a', 'format', 'c'.repeat(64));
    const b = key('tenant-b');
    store.put(a, bytes('aa'));
    store.put(b, bytes('cccc'));
    store.put(aOther, bytes('bbb'));
    expect(store.removeTenant('tenant-a')).toEqual({ entriesRemoved: 2, bytesRemoved: 5 });
    expect(store.get(a)).toBeUndefined();
    expect(store.get(aOther)).toBeUndefined();
    expect(store.get(b)).toEqual(bytes('cccc'));
    expect(store.bytesUsed).toBe(4);
    expect(store.metrics('lint').evictions).toBe(0);
    expect(store.removeTenant('tenant-a')).toEqual({ entriesRemoved: 0, bytesRemoved: 0 });
    expect(store.put(a, bytes('new'))).toBe(false);
  });

  it('does not confuse tenants with identical digests or lose a replacement before removal', () => {
    const store = new MemoryToolResultStore(12);
    const a = key('tenant-a');
    const b = key('tenant-b');
    store.put(a, bytes('old'));
    store.put(a, bytes('fresh'));
    store.put(b, bytes('peer'));
    expect(store.removeTenant('tenant-a')).toEqual({ entriesRemoved: 1, bytesRemoved: 5 });
    expect(store.get(b)).toEqual(bytes('peer'));
    expect(store.bytesUsed).toBe(4);
  });

  it('blocks delayed getOrExecuteToolResult writes after offboarding', async () => {
    const store = new MemoryToolResultStore(20);
    const wait = deferred<{ status: 'succeeded'; output: Uint8Array }>();
    const pending = getOrExecuteToolResult(store, key('tenant-a'), () => wait.promise);
    store.removeTenant('tenant-a');
    wait.resolve({ status: 'succeeded', output: bytes('late') });
    await pending;
    expect(store.bytesUsed).toBe(0);
    expect(store.get(key('tenant-a'))).toBeUndefined();
  });

  it('blocks delayed cached pack executor writes after offboarding', async () => {
    const store = new MemoryToolResultStore(20);
    const wait = deferred<Awaited<ReturnType<ToolPackPorts['execute']>>>();
    const execute = vi.fn(() => wait.promise);
    const cached = createCachedToolPackExecutor({
      store,
      resolveDigests: () => ({ configDigest: digest, blobDigest: 'b'.repeat(64) }),
      execute,
    });
    const input = {
      toolId: 'lint',
      version: '1.0.0',
      snapshot: { tenantId: 'tenant-a' },
      maxReportBytes: 20,
    } as ToolPackExecution;
    const pending = cached(input);
    store.removeTenant('tenant-a');
    wait.resolve({ status: 'succeeded', report: bytes('late') });
    await pending;
    expect(store.bytesUsed).toBe(0);
    expect(store.get(key('tenant-a'))).toBeUndefined();
  });

  it('keeps capacity eviction metrics and LRU behavior after removal', () => {
    const store = new MemoryToolResultStore(6);
    const a = key('tenant-a');
    const b = key('tenant-b');
    const c = key('tenant-c');
    store.put(a, bytes('aa'));
    store.put(b, bytes('bb'));
    store.removeTenant('tenant-a');
    store.put(c, bytes('cc'));
    expect(store.get(b)).toEqual(bytes('bb'));
    store.put(key('tenant-d'), bytes('dddd'));
    expect(store.get(c)).toBeUndefined();
    expect(store.metrics('lint').evictions).toBe(1);
    expect(store.bytesUsed).toBe(6);
  });
});
