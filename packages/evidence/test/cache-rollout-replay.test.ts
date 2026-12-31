import { describe, expect, it, vi } from 'vitest';
import { createCachedToolPackExecutor } from '../src/cached-pack-executor.js';
import type { ToolPackExecution, ToolPackPorts } from '../src/tool-pack-runner.js';
import { MemoryToolResultStore } from '../src/tool-result-cache.js';

const TENANT_A = '11111111-1111-1111-1111-111111111111';
const TENANT_B = '22222222-2222-2222-2222-222222222222';
const REVIEW_RUN_ID = '33333333-3333-3333-3333-333333333333';
const SNAPSHOT_ID = '44444444-4444-4444-4444-444444444444';
const HEAD_SHA = 'd'.repeat(40);
const BLOB_DIGEST = 'b'.repeat(64);
const CONFIG_A = 'a'.repeat(64);
const CONFIG_B = 'c'.repeat(64);
const CONFIG_C = 'e'.repeat(64);
const MAX_REPORT_BYTES = 64;

const bytes = (length: number, value: number) => new Uint8Array(length).fill(value);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function makeExecution(options: {
  toolId?: string;
  version: string;
  configurationRef: string;
  tenantId?: string;
  blobDigest?: string;
  maxReportBytes?: number;
}): ToolPackExecution {
  const tenantId = options.tenantId ?? TENANT_A;
  return {
    toolId: options.toolId ?? 'scanner',
    version: options.version,
    configurationRef: options.configurationRef,
    maxReportBytes: options.maxReportBytes ?? MAX_REPORT_BYTES,
    snapshot: {
      tenantId,
      reviewRunId: REVIEW_RUN_ID,
      headSha: HEAD_SHA,
      snapshotId: SNAPSHOT_ID,
      contentHash: options.blobDigest ?? BLOB_DIGEST,
    },
  };
}

function createHarness(
  budget: number,
  configByRef: Readonly<Record<string, string>>,
  execute: ToolPackPorts['execute'],
) {
  const store = new MemoryToolResultStore(budget);
  const cachedExecute = createCachedToolPackExecutor({
    store,
    resolveDigests: (input) => {
      const configDigest = configByRef[input.configurationRef];
      if (!configDigest) throw new Error(`Unknown configuration ref: ${input.configurationRef}`);
      return { configDigest, blobDigest: input.snapshot.contentHash };
    },
    execute,
  });
  return { store, cachedExecute };
}

describe('cache rollout replay', () => {
  const configByRef = {
    'cfg-a': CONFIG_A,
    'cfg-b': CONFIG_B,
    'cfg-c': CONFIG_C,
  };

  it.each(['old-then-new', 'new-then-old'] as const)(
    'isolates overlapping versions, config switches, oversized output and tenants (%s)',
    async (completionOrder) => {
      const oldConfigABytes = bytes(4, 0x11);
      const newConfigABytes = bytes(4, 0x22);
      const newConfigBBytes = bytes(4, 0x33);
      const tenantBNewConfigABytes = bytes(4, 0x44);
      const oversizedBytes = bytes(13, 0xee);

      const oldDeferred = deferred<Awaited<ReturnType<ToolPackPorts['execute']>>>();
      const newDeferred = deferred<Awaited<ReturnType<ToolPackPorts['execute']>>>();

      let oldExecutions = 0;
      let newExecutions = 0;
      const execute = vi.fn<ToolPackPorts['execute']>(async (input) => {
        if (input.version === '1.0.0' && input.configurationRef === 'cfg-a') {
          oldExecutions++;
          return oldDeferred.promise;
        }
        if (input.version === '2.0.0' && input.configurationRef === 'cfg-a') {
          newExecutions++;
          if (input.snapshot.tenantId === TENANT_B) {
            return { status: 'succeeded', report: tenantBNewConfigABytes };
          }
          return newDeferred.promise;
        }
        if (input.version === '2.0.0' && input.configurationRef === 'cfg-b') {
          newExecutions++;
          return { status: 'succeeded', report: newConfigBBytes };
        }
        if (input.version === '2.0.0' && input.configurationRef === 'cfg-c') {
          newExecutions++;
          return { status: 'succeeded', report: oversizedBytes };
        }
        throw new Error(
          `Unexpected execution: ${input.version} ${input.configurationRef} ${input.snapshot.tenantId}`,
        );
      });

      const { store, cachedExecute } = createHarness(12, configByRef, execute);

      // 1. Launch old and new versions concurrently against the same config and blob.
      const pendingOld = cachedExecute(
        makeExecution({ version: '1.0.0', configurationRef: 'cfg-a' }),
      );
      const pendingNew = cachedExecute(
        makeExecution({ version: '2.0.0', configurationRef: 'cfg-a' }),
      );

      expect(execute).toHaveBeenCalledTimes(2);
      expect(oldExecutions).toBe(1);
      expect(newExecutions).toBe(1);
      expect(store.bytesUsed).toBe(0);
      expect(store.metrics('scanner')).toEqual({ hits: 0, misses: 2, evictions: 0 });

      if (completionOrder === 'old-then-new') {
        oldDeferred.resolve({ status: 'succeeded', report: oldConfigABytes });
        expect(await pendingOld).toEqual({ status: 'succeeded', report: oldConfigABytes });
        expect(store.bytesUsed).toBe(4);
        newDeferred.resolve({ status: 'succeeded', report: newConfigABytes });
        expect(await pendingNew).toEqual({ status: 'succeeded', report: newConfigABytes });
      } else {
        newDeferred.resolve({ status: 'succeeded', report: newConfigABytes });
        expect(await pendingNew).toEqual({ status: 'succeeded', report: newConfigABytes });
        expect(store.bytesUsed).toBe(4);
        oldDeferred.resolve({ status: 'succeeded', report: oldConfigABytes });
        expect(await pendingOld).toEqual({ status: 'succeeded', report: oldConfigABytes });
      }

      expect(store.bytesUsed).toBe(8);
      expect(store.metrics('scanner')).toEqual({ hits: 0, misses: 2, evictions: 0 });

      // 2. Both versions hit independently; access old first so old is LRU.
      expect(
        await cachedExecute(makeExecution({ version: '1.0.0', configurationRef: 'cfg-a' })),
      ).toEqual({ status: 'succeeded', report: oldConfigABytes });
      expect(
        await cachedExecute(makeExecution({ version: '2.0.0', configurationRef: 'cfg-a' })),
      ).toEqual({ status: 'succeeded', report: newConfigABytes });
      expect(execute).toHaveBeenCalledTimes(2);
      expect(store.metrics('scanner')).toEqual({ hits: 2, misses: 2, evictions: 0 });

      // 3. Change config independently while keeping the blob fixed.
      expect(
        await cachedExecute(makeExecution({ version: '2.0.0', configurationRef: 'cfg-b' })),
      ).toEqual({ status: 'succeeded', report: newConfigBBytes });
      expect(execute).toHaveBeenCalledTimes(3);
      expect(store.bytesUsed).toBe(12);
      expect(store.metrics('scanner')).toEqual({ hits: 2, misses: 3, evictions: 0 });

      // 4. Return to the earlier config; entry is still cached and its recency refreshes.
      // LRU order becomes: [old/cfg-a, new/cfg-b, new/cfg-a].
      expect(
        await cachedExecute(makeExecution({ version: '2.0.0', configurationRef: 'cfg-a' })),
      ).toEqual({ status: 'succeeded', report: newConfigABytes });
      expect(execute).toHaveBeenCalledTimes(3);
      expect(store.metrics('scanner')).toEqual({ hits: 3, misses: 3, evictions: 0 });

      // 5. Second tenant with identical digests misses independently and evicts oldest (old/cfg-a).
      expect(
        await cachedExecute(
          makeExecution({ version: '2.0.0', configurationRef: 'cfg-a', tenantId: TENANT_B }),
        ),
      ).toEqual({ status: 'succeeded', report: tenantBNewConfigABytes });
      expect(execute).toHaveBeenCalledTimes(4);
      expect(store.bytesUsed).toBe(12);
      expect(store.metrics('scanner')).toEqual({ hits: 3, misses: 4, evictions: 1 });

      // 6. Oversized output (> store budget, <= maxReportBytes) is returned without evicting anything.
      expect(
        await cachedExecute(makeExecution({ version: '2.0.0', configurationRef: 'cfg-c' })),
      ).toEqual({ status: 'succeeded', report: oversizedBytes });
      expect(execute).toHaveBeenCalledTimes(5);
      expect(store.bytesUsed).toBe(12);
      expect(store.metrics('scanner')).toEqual({ hits: 3, misses: 5, evictions: 1 });

      // 7. All three retained entries remain intact with their exact bytes and tenant isolation.
      expect(
        await cachedExecute(makeExecution({ version: '2.0.0', configurationRef: 'cfg-b' })),
      ).toEqual({ status: 'succeeded', report: newConfigBBytes });
      expect(
        await cachedExecute(
          makeExecution({ version: '2.0.0', configurationRef: 'cfg-a', tenantId: TENANT_B }),
        ),
      ).toEqual({ status: 'succeeded', report: tenantBNewConfigABytes });
      expect(
        await cachedExecute(makeExecution({ version: '2.0.0', configurationRef: 'cfg-a' })),
      ).toEqual({ status: 'succeeded', report: newConfigABytes });

      expect(execute).toHaveBeenCalledTimes(5);
      expect(oldExecutions).toBe(1);
      expect(newExecutions).toBe(4);
      expect(store.bytesUsed).toBe(12);
      expect(store.metrics('scanner')).toEqual({ hits: 6, misses: 5, evictions: 1 });
    },
  );

  it('never lets a late old-version result satisfy a newer key after eviction and repopulation', async () => {
    const oldBytes = bytes(4, 0x11);
    const newInitialBytes = bytes(4, 0x21);
    const newRepopulatedBytes = bytes(4, 0x22);
    const auditOneBytes = bytes(4, 0xa1);
    const auditTwoBytes = bytes(4, 0xa2);

    const oldDeferred = deferred<Awaited<ReturnType<ToolPackPorts['execute']>>>();
    const newInitialDeferred = deferred<Awaited<ReturnType<ToolPackPorts['execute']>>>();

    let newCalls = 0;
    const execute = vi.fn<ToolPackPorts['execute']>(async (input) => {
      if (input.toolId === 'scanner' && input.version === '1.0.0') {
        return oldDeferred.promise;
      }
      if (input.toolId === 'scanner' && input.version === '2.0.0') {
        newCalls++;
        if (newCalls === 1) return newInitialDeferred.promise;
        return { status: 'succeeded', report: newRepopulatedBytes };
      }
      throw new Error(`Unexpected execution: ${input.toolId} ${input.version}`);
    });

    const { store, cachedExecute } = createHarness(8, configByRef, execute);

    // Launch both old and new versions concurrently.
    const pendingOld = cachedExecute(
      makeExecution({ version: '1.0.0', configurationRef: 'cfg-a' }),
    );
    const pendingNewInitial = cachedExecute(
      makeExecution({ version: '2.0.0', configurationRef: 'cfg-a' }),
    );
    expect(execute).toHaveBeenCalledTimes(2);
    expect(store.metrics('scanner')).toEqual({ hits: 0, misses: 2, evictions: 0 });

    // Resolve the newer version first; it occupies 4 of 8 bytes.
    newInitialDeferred.resolve({ status: 'succeeded', report: newInitialBytes });
    expect(await pendingNewInitial).toEqual({ status: 'succeeded', report: newInitialBytes });
    expect(store.bytesUsed).toBe(4);

    // Fill with a second tool to evict the newer scanner entry.
    const auditKeyBase = {
      tenantId: TENANT_A,
      toolId: 'audit',
      version: '1.0.0',
      configDigest: CONFIG_A,
    };
    expect(store.put({ ...auditKeyBase, blobDigest: '1'.repeat(64) }, auditOneBytes)).toBe(true);
    expect(store.put({ ...auditKeyBase, blobDigest: '2'.repeat(64) }, auditTwoBytes)).toBe(true);
    expect(store.bytesUsed).toBe(8);
    expect(store.metrics('scanner')).toEqual({ hits: 0, misses: 2, evictions: 1 });
    expect(store.metrics('audit')).toEqual({ hits: 0, misses: 0, evictions: 0 });

    // Repopulate the newer key; this evicts audit #1.
    expect(
      await cachedExecute(makeExecution({ version: '2.0.0', configurationRef: 'cfg-a' })),
    ).toEqual({ status: 'succeeded', report: newRepopulatedBytes });
    expect(execute).toHaveBeenCalledTimes(3);
    expect(store.bytesUsed).toBe(8);
    expect(store.metrics('scanner')).toEqual({ hits: 0, misses: 3, evictions: 1 });
    expect(store.metrics('audit')).toEqual({ hits: 0, misses: 0, evictions: 1 });

    // Resolve the late old result; it stores only under 1.0.0 and evicts audit #2.
    oldDeferred.resolve({ status: 'succeeded', report: oldBytes });
    expect(await pendingOld).toEqual({ status: 'succeeded', report: oldBytes });
    expect(store.bytesUsed).toBe(8);
    expect(store.metrics('audit')).toEqual({ hits: 0, misses: 0, evictions: 2 });

    // The newer key must still hit with its repopulated bytes, never the late old bytes.
    expect(
      await cachedExecute(makeExecution({ version: '2.0.0', configurationRef: 'cfg-a' })),
    ).toEqual({ status: 'succeeded', report: newRepopulatedBytes });
    expect(
      await cachedExecute(makeExecution({ version: '1.0.0', configurationRef: 'cfg-a' })),
    ).toEqual({ status: 'succeeded', report: oldBytes });

    expect(execute).toHaveBeenCalledTimes(3);
    expect(newCalls).toBe(2);
    expect(store.metrics('scanner')).toEqual({ hits: 2, misses: 3, evictions: 1 });
    expect(store.metrics('audit')).toEqual({ hits: 0, misses: 0, evictions: 2 });
  });

  it('preserves independent concurrent misses, replacement semantics and oversized refusal', async () => {
    const firstBytes = bytes(4, 0x51);
    const secondBytes = bytes(4, 0x52);
    const oversizedBytes = bytes(9, 0x99);

    const firstDeferred = deferred<Awaited<ReturnType<ToolPackPorts['execute']>>>();
    const secondDeferred = deferred<Awaited<ReturnType<ToolPackPorts['execute']>>>();
    const oversizedDeferred = deferred<Awaited<ReturnType<ToolPackPorts['execute']>>>();

    let calls = 0;
    const execute = vi.fn<ToolPackPorts['execute']>(async () => {
      calls++;
      if (calls === 1) return firstDeferred.promise;
      if (calls === 2) return secondDeferred.promise;
      return oversizedDeferred.promise;
    });

    const { store, cachedExecute } = createHarness(8, configByRef, execute);
    const req = makeExecution({ version: '2.0.0', configurationRef: 'cfg-a' });

    const pendingFirst = cachedExecute(req);
    const pendingSecond = cachedExecute(req);
    const pendingOversized = cachedExecute(req);

    // All three concurrent misses execute independently without coalescing.
    expect(execute).toHaveBeenCalledTimes(3);
    expect(store.metrics('scanner')).toEqual({ hits: 0, misses: 3, evictions: 0 });

    firstDeferred.resolve({ status: 'succeeded', report: firstBytes });
    expect(await pendingFirst).toEqual({ status: 'succeeded', report: firstBytes });
    expect(store.bytesUsed).toBe(4);

    // Same-key replacement refreshes recency and does not count as an eviction.
    secondDeferred.resolve({ status: 'succeeded', report: secondBytes });
    expect(await pendingSecond).toEqual({ status: 'succeeded', report: secondBytes });
    expect(store.bytesUsed).toBe(4);
    expect(store.metrics('scanner')).toEqual({ hits: 0, misses: 3, evictions: 0 });

    // Oversized completion for the same key is returned to caller but refused by the store.
    oversizedDeferred.resolve({ status: 'succeeded', report: oversizedBytes });
    expect(await pendingOversized).toEqual({ status: 'succeeded', report: oversizedBytes });
    expect(store.bytesUsed).toBe(4);
    expect(store.metrics('scanner')).toEqual({ hits: 0, misses: 3, evictions: 0 });

    // Later hit still returns the last accepted value without re-executing.
    expect(await cachedExecute(req)).toEqual({ status: 'succeeded', report: secondBytes });
    expect(execute).toHaveBeenCalledTimes(3);
    expect(store.metrics('scanner')).toEqual({ hits: 1, misses: 3, evictions: 0 });
  });
});
