import { describe, expect, it } from 'vitest';
import {
  deliverToolCacheReport,
  type ToolCacheReportSink,
} from '../src/tool-cache-report-delivery.js';
import type { ToolCacheReport } from '../src/tool-cache-report.js';
import { MemoryToolResultStore, getOrExecuteToolResult } from '../src/tool-result-cache.js';

const key = (toolId: string, blob: string) => ({
  tenantId: 'tenant-overlap',
  toolId,
  version: '1.0.0',
  configDigest: 'c'.repeat(64),
  blobDigest: blob.repeat(64),
});

const bytes = (value: number, size: number) => new Uint8Array(size).fill(value);

interface DeferredCall {
  readonly report: ToolCacheReport;
  readonly resolve: () => void;
  readonly reject: (reason?: unknown) => void;
}

function createDeferredSink() {
  const calls: DeferredCall[] = [];
  const sink: ToolCacheReportSink = (report) =>
    new Promise<void>((resolve, reject) => {
      calls.push({ report, resolve, reject });
    });
  return { calls, sink };
}

interface LedgerCounts {
  hits: number;
  misses: number;
  evictions: number;
}

/** Independent per-tool operation ledger built solely from observed calls and evictions. */
function createOperationLedger(catalog: readonly string[], byteBudget: number) {
  const counts = new Map<string, LedgerCounts>();
  const ensure = (toolId: string): LedgerCounts => {
    let entry = counts.get(toolId);
    if (!entry) {
      entry = { hits: 0, misses: 0, evictions: 0 };
      counts.set(toolId, entry);
    }
    return entry;
  };
  return {
    recordLookup(toolId: string, hit: boolean) {
      const entry = ensure(toolId);
      if (hit) entry.hits += 1;
      else entry.misses += 1;
    },
    recordEviction(toolId: string) {
      ensure(toolId).evictions += 1;
    },
    metrics(toolId: string) {
      const entry = counts.get(toolId) ?? { hits: 0, misses: 0, evictions: 0 };
      return { hits: entry.hits, misses: entry.misses, evictions: entry.evictions };
    },
    snapshot(retainedOutputBytes: number): ToolCacheReport {
      return {
        tools: catalog.map((toolId) => {
          const { hits, misses, evictions } = this.metrics(toolId);
          const lookups = hits + misses;
          return {
            toolId,
            hits,
            misses,
            evictions,
            hitRate: lookups === 0 ? null : hits / lookups,
          };
        }),
        retainedOutputBytes,
        byteBudget,
      };
    },
  };
}

function expectFrozenReport(report: ToolCacheReport) {
  expect(Object.isFrozen(report)).toBe(true);
  expect(Object.isFrozen(report.tools)).toBe(true);
  for (const row of report.tools) {
    expect(Object.isFrozen(row)).toBe(true);
  }
}

describe('overlapping tool cache report deliveries', () => {
  it('preserves point-in-time hit rates across recency changes, cross-tool eviction, refill, and out-of-order failure', async () => {
    const budget = 6;
    const store = new MemoryToolResultStore(budget);
    const catalog = ['alpha', 'beta', 'gamma', 'delta', 'idle-early', 'idle-late'] as const;
    const ledger = createOperationLedger(catalog, budget);

    const runGet = async (toolId: string, blob: string, value: number, size: number) => {
      let executed = false;
      const result = await getOrExecuteToolResult(store, key(toolId, blob), async () => {
        executed = true;
        return { status: 'succeeded', output: bytes(value, size) };
      });
      ledger.recordLookup(toolId, !executed);
      expect(store.bytesUsed).toBeLessThanOrEqual(budget);
      return { executed, result };
    };

    // Phase 1: fill the 6-byte budget and hit alpha so LRU order becomes [beta(2), gamma(2), alpha(2)].
    expect((await runGet('alpha', '1', 1, 2)).executed).toBe(true);
    expect((await runGet('beta', '2', 2, 2)).executed).toBe(true);
    expect((await runGet('gamma', '3', 3, 2)).executed).toBe(true);
    const alphaWarm = await runGet('alpha', '1', 9, 2);
    expect(alphaWarm.executed).toBe(false);
    expect(alphaWarm.result).toEqual({ status: 'succeeded', output: bytes(1, 2) });
    expect(store.bytesUsed).toBe(6);

    const { calls, sink } = createDeferredSink();
    const firstSnapshot = ledger.snapshot(store.bytesUsed);
    const firstDelivery = deliverToolCacheReport(store, catalog, sink);

    expect(calls).toHaveLength(1);
    const firstCall = calls[0]!;
    expectFrozenReport(firstCall.report);
    expect(firstCall.report).toEqual(firstSnapshot);

    // Phase 2: while first sink stays open, change recency, force cross-tool evictions, and refill to budget.
    // Hit beta -> LRU order becomes [gamma(2), alpha(2), beta(2)].
    const betaWarm = await runGet('beta', '2', 9, 2);
    expect(betaWarm.executed).toBe(false);
    expect(betaWarm.result).toEqual({ status: 'succeeded', output: bytes(2, 2) });

    // Insert delta (3 bytes) -> evicts gamma(2) and alpha(2); order becomes [beta(2), delta(3)], used = 5.
    expect((await runGet('delta', '4', 4, 3)).executed).toBe(true);
    ledger.recordEviction('gamma');
    ledger.recordEviction('alpha');
    expect(store.bytesUsed).toBe(5);

    // Re-insert gamma (2 bytes) -> evicts beta(2); order becomes [delta(3), gamma(2)], used = 5.
    expect((await runGet('gamma', '3', 3, 2)).executed).toBe(true);
    ledger.recordEviction('beta');
    expect(store.bytesUsed).toBe(5);

    // Hit delta -> order becomes [gamma(2), delta(3)], used = 5.
    const deltaWarm = await runGet('delta', '4', 9, 3);
    expect(deltaWarm.executed).toBe(false);
    expect(deltaWarm.result).toEqual({ status: 'succeeded', output: bytes(4, 3) });

    // Refill with alpha (1 byte) -> fits within 6 bytes, no eviction; order becomes [gamma(2), delta(3), alpha(1)].
    expect((await runGet('alpha', '5', 5, 1)).executed).toBe(true);
    expect(store.bytesUsed).toBe(6);

    const secondSnapshot = ledger.snapshot(store.bytesUsed);
    const secondDelivery = deliverToolCacheReport(store, catalog, sink);

    expect(calls).toHaveLength(2);
    const secondCall = calls[1]!;
    expectFrozenReport(secondCall.report);
    expect(secondCall.report).toEqual(secondSnapshot);
    expect(firstCall.report).toEqual(firstSnapshot);

    // Phase 3: complete second delivery before rejecting the first with sentinel error text.
    secondCall.resolve();
    const secondResult = await secondDelivery;
    expect(secondResult).toEqual({ status: 'delivered', report: secondSnapshot });
    expect(Object.isFrozen(secondResult)).toBe(true);

    const sentinel = 'sink-timeout-secret-sentinel-9f3a';
    firstCall.reject(new Error(sentinel));
    const firstResult = await firstDelivery;
    expect(firstResult).toEqual({
      status: 'failed',
      reason: 'sink_rejected',
      report: firstSnapshot,
    });
    expect(Object.isFrozen(firstResult)).toBe(true);
    expect(JSON.stringify(firstResult)).not.toContain(sentinel);

    // Phase 4: verify failed export did not reset counters, alter retained bytes, or perturb next eviction.
    expect(store.bytesUsed).toBe(6);
    expect(store.byteBudget).toBe(budget);
    for (const toolId of catalog) {
      expect(store.metrics(toolId)).toEqual(ledger.metrics(toolId));
    }

    // Inserting delta (2 bytes) must evict only the LRU entry: gamma(2), leaving delta(3) and alpha(1) intact.
    expect((await runGet('delta', '6', 6, 2)).executed).toBe(true);
    ledger.recordEviction('gamma');
    expect(store.bytesUsed).toBe(6);

    const gammaCheck = store.get(key('gamma', '3'));
    ledger.recordLookup('gamma', gammaCheck !== undefined);
    expect(gammaCheck).toBeUndefined();

    const deltaRetained = store.get(key('delta', '4'));
    ledger.recordLookup('delta', deltaRetained !== undefined);
    expect(deltaRetained).toEqual(bytes(4, 3));

    const alphaRetained = store.get(key('alpha', '5'));
    ledger.recordLookup('alpha', alphaRetained !== undefined);
    expect(alphaRetained).toEqual(bytes(5, 1));

    for (const toolId of catalog) {
      expect(store.metrics(toolId)).toEqual(ledger.metrics(toolId));
    }
    expect(store.metrics('idle-early')).toEqual({ hits: 0, misses: 0, evictions: 0 });
    expect(store.metrics('idle-late')).toEqual({ hits: 0, misses: 0, evictions: 0 });
  });

  it('isolates a synchronous sink throw without exposing text or perturbing subsequent eviction', async () => {
    const budget = 4;
    const store = new MemoryToolResultStore(budget);
    const catalog = ['alpha', 'beta', 'gamma', 'idle'] as const;
    const ledger = createOperationLedger(catalog, budget);

    store.put(key('alpha', '1'), bytes(1, 2));
    store.put(key('beta', '2'), bytes(2, 2));
    expect(store.bytesUsed).toBe(4);

    // Promote alpha so beta is the next eviction victim.
    const alphaHit = store.get(key('alpha', '1'));
    ledger.recordLookup('alpha', alphaHit !== undefined);
    expect(alphaHit).toEqual(bytes(1, 2));

    const sentinel = 'sync-sink-error-sentinel-4c1d';
    const throwingSink: ToolCacheReportSink = () => {
      throw new Error(sentinel);
    };

    const expectedSnapshot = ledger.snapshot(store.bytesUsed);
    const result = await deliverToolCacheReport(store, catalog, throwingSink);
    expect(result).toEqual({
      status: 'failed',
      reason: 'sink_rejected',
      report: expectedSnapshot,
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(JSON.stringify(result)).not.toContain(sentinel);

    // Retained bytes, counters, and LRU order remain unchanged after the throw.
    expect(store.bytesUsed).toBe(4);
    for (const toolId of catalog) {
      expect(store.metrics(toolId)).toEqual(ledger.metrics(toolId));
    }

    // Inserting gamma (2 bytes) must evict beta (LRU), not alpha.
    expect(store.put(key('gamma', '3'), bytes(3, 2))).toBe(true);
    ledger.recordEviction('beta');
    expect(store.bytesUsed).toBe(4);

    const betaAfter = store.get(key('beta', '2'));
    ledger.recordLookup('beta', betaAfter !== undefined);
    expect(betaAfter).toBeUndefined();

    const alphaAfter = store.get(key('alpha', '1'));
    ledger.recordLookup('alpha', alphaAfter !== undefined);
    expect(alphaAfter).toEqual(bytes(1, 2));

    for (const toolId of catalog) {
      expect(store.metrics(toolId)).toEqual(ledger.metrics(toolId));
    }
  });
});
