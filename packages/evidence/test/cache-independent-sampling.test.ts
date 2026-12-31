import { describe, expect, it } from 'vitest';
import {
  createToolCacheIntervalSampler,
  type ToolCacheIntervalMetrics,
  type ToolCacheIntervalSampler,
} from '../src/cache-interval-metrics.js';
import { createToolCacheReport } from '../src/tool-cache-report.js';
import { MemoryToolResultStore, type ToolResultKey } from '../src/tool-result-cache.js';

interface CounterSnapshot {
  hits: number;
  misses: number;
  evictions: number;
}

interface LedgerEntry {
  id: string;
  toolId: string;
  output: Uint8Array;
}

const makeKey = (
  toolId: string,
  blobChar: string,
  tenantId = 'tenant-a',
  version = '1.0.0',
  configChar = 'c',
): ToolResultKey => ({
  tenantId,
  toolId,
  version,
  configDigest: configChar.repeat(64),
  blobDigest: blobChar.repeat(64),
});

const encodeKey = (key: ToolResultKey): string =>
  JSON.stringify([key.tenantId, key.toolId, key.version, key.configDigest, key.blobDigest]);

const filledBytes = (size: number, fillByte: number): Uint8Array =>
  new Uint8Array(size).fill(fillByte);

/**
 * Array-backed LRU ledger that tracks expected store state and cumulative
 * per-tool counters independently of MemoryToolResultStore internals.
 */
class OperationLedger {
  private readonly lru: LedgerEntry[] = [];
  private readonly counters = new Map<string, CounterSnapshot>();
  readonly byteBudget: number;
  private retained = 0;

  constructor(byteBudget: number) {
    this.byteBudget = byteBudget;
  }

  get retainedOutputBytes(): number {
    return this.retained;
  }

  private getCounter(toolId: string): CounterSnapshot {
    let entry = this.counters.get(toolId);
    if (!entry) {
      entry = { hits: 0, misses: 0, evictions: 0 };
      this.counters.set(toolId, entry);
    }
    return entry;
  }

  get(key: ToolResultKey): Uint8Array | undefined {
    const id = encodeKey(key);
    const index = this.lru.findIndex((item) => item.id === id);
    if (index === -1) {
      this.getCounter(key.toolId).misses += 1;
      return undefined;
    }
    this.getCounter(key.toolId).hits += 1;
    const [found] = this.lru.splice(index, 1);
    this.lru.push(found!);
    return found!.output.slice();
  }

  put(key: ToolResultKey, output: Uint8Array): boolean {
    if (output.byteLength === 0 || output.byteLength > this.byteBudget) {
      return false;
    }
    const copy = output.slice();
    const id = encodeKey(key);
    const existingIndex = this.lru.findIndex((item) => item.id === id);
    if (existingIndex !== -1) {
      const [previous] = this.lru.splice(existingIndex, 1);
      this.retained -= previous!.output.byteLength;
    }
    while (this.retained + copy.byteLength > this.byteBudget) {
      const victim = this.lru.shift();
      if (!victim) {
        throw new Error('Ledger accounting error');
      }
      this.retained -= victim.output.byteLength;
      this.getCounter(victim.toolId).evictions += 1;
    }
    this.lru.push({ id, toolId: key.toolId, output: copy });
    this.retained += copy.byteLength;
    return true;
  }

  snapshotTotals(catalog: readonly string[]): Map<string, CounterSnapshot> {
    const snapshot = new Map<string, CounterSnapshot>();
    for (const toolId of catalog) {
      const current = this.counters.get(toolId) ?? { hits: 0, misses: 0, evictions: 0 };
      snapshot.set(toolId, { ...current });
    }
    return snapshot;
  }

  expectedReport(catalog: readonly string[]) {
    return {
      tools: catalog.map((toolId) => {
        const { hits, misses, evictions } = this.counters.get(toolId) ?? {
          hits: 0,
          misses: 0,
          evictions: 0,
        };
        const lookups = hits + misses;
        return {
          toolId,
          hits,
          misses,
          evictions,
          hitRate: lookups === 0 ? null : hits / lookups,
        };
      }),
      retainedOutputBytes: this.retained,
      byteBudget: this.byteBudget,
    };
  }
}

class LedgerBackedWindow {
  readonly sampler: ToolCacheIntervalSampler;
  readonly catalog: readonly string[];
  readonly initialBaseline: Map<string, CounterSnapshot>;
  private baseline: Map<string, CounterSnapshot>;
  readonly samples: ToolCacheIntervalMetrics[] = [];
  private readonly ledger: OperationLedger;

  constructor(store: MemoryToolResultStore, ledger: OperationLedger, catalog: readonly string[]) {
    this.catalog = [...catalog];
    this.ledger = ledger;
    this.initialBaseline = ledger.snapshotTotals(this.catalog);
    this.baseline = ledger.snapshotTotals(this.catalog);
    this.sampler = createToolCacheIntervalSampler(store, this.catalog);
  }

  sampleAndVerify(): ToolCacheIntervalMetrics {
    const current = this.ledger.snapshotTotals(this.catalog);
    const expected: ToolCacheIntervalMetrics = {
      tools: this.catalog.map((toolId) => {
        const prev = this.baseline.get(toolId)!;
        const curr = current.get(toolId)!;
        const hits = curr.hits - prev.hits;
        const misses = curr.misses - prev.misses;
        const evictions = curr.evictions - prev.evictions;
        const lookups = hits + misses;
        return {
          toolId,
          hits,
          misses,
          evictions,
          hitRate: lookups === 0 ? null : hits / lookups,
        };
      }),
      retainedOutputBytes: this.ledger.retainedOutputBytes,
      byteBudget: this.ledger.byteBudget,
    };

    const actual = this.sampler.sample();
    expect(actual).toEqual(expected);
    expect(Object.isFrozen(actual)).toBe(true);
    expect(Object.isFrozen(actual.tools)).toBe(true);
    for (const row of actual.tools) {
      expect(Object.isFrozen(row)).toBe(true);
    }

    this.baseline = current;
    this.samples.push(actual);
    return actual;
  }

  reconcileWithReport(store: MemoryToolResultStore): void {
    const expectedTools = this.catalog.map((toolId, index) => {
      const base = this.initialBaseline.get(toolId)!;
      let hits = base.hits;
      let misses = base.misses;
      let evictions = base.evictions;
      for (const windowSample of this.samples) {
        const entry = windowSample.tools[index]!;
        hits += entry.hits;
        misses += entry.misses;
        evictions += entry.evictions;
      }
      const lookups = hits + misses;
      return {
        toolId,
        hits,
        misses,
        evictions,
        hitRate: lookups === 0 ? null : hits / lookups,
      };
    });

    const report = createToolCacheReport(store, this.catalog);
    expect(report).toEqual({
      tools: expectedTools,
      retainedOutputBytes: this.ledger.retainedOutputBytes,
      byteBudget: this.ledger.byteBudget,
    });
    expect(report).toEqual(this.ledger.expectedReport(this.catalog));
  }
}

function runGet(store: MemoryToolResultStore, ledger: OperationLedger, key: ToolResultKey): void {
  const actual = store.get(key);
  const expected = ledger.get(key);
  expect(actual).toEqual(expected);
  expect(store.bytesUsed).toBe(ledger.retainedOutputBytes);
}

function runPut(
  store: MemoryToolResultStore,
  ledger: OperationLedger,
  key: ToolResultKey,
  output: Uint8Array,
): void {
  const actual = store.put(key, output);
  const expected = ledger.put(key, output);
  expect(actual).toBe(expected);
  expect(store.bytesUsed).toBe(ledger.retainedOutputBytes);
}

describe('independent cache interval sampling', () => {
  it('reconciles staggered overlapping windows against an independent ledger and final report', () => {
    const budget = 10;
    const store = new MemoryToolResultStore(budget);
    const ledger = new OperationLedger(budget);

    const catalogA = ['shared', 'alpha', 'idle'] as const;
    const catalogB = ['shared', 'beta', 'idle'] as const;
    const allTools = ['shared', 'alpha', 'beta', 'outsider', 'idle'] as const;

    const alphaKey = makeKey('alpha', '1');
    const sharedKey = makeKey('shared', '2');
    const betaKey = makeKey('beta', '3');
    const outsiderKey = makeKey('outsider', '4');

    // Start sampler A at the beginning (baseline: all zeros).
    const windowA = new LedgerBackedWindow(store, ledger, catalogA);

    // Phase 1: warm alpha (4 bytes) and shared (4 bytes), then hit shared.
    runGet(store, ledger, alphaKey); // alpha miss
    runPut(store, ledger, alphaKey, filledBytes(4, 1));
    runGet(store, ledger, sharedKey); // shared miss
    runPut(store, ledger, sharedKey, filledBytes(4, 2));
    runGet(store, ledger, sharedKey); // shared hit; LRU order is [alpha(4), shared(4)]

    // Start sampler B after Phase 1 so its baseline captures existing counts.
    const windowB = new LedgerBackedWindow(store, ledger, catalogB);

    // Phase 2: hit alpha (refreshes recency -> [shared(4), alpha(4)]), then
    // insert beta (4 bytes, outside catalog A) which evicts shared (4 bytes).
    runGet(store, ledger, alphaKey); // alpha hit
    runGet(store, ledger, betaKey); // beta miss
    runPut(store, ledger, betaKey, filledBytes(4, 3)); // evicts shared; LRU [alpha(4), beta(4)]
    runGet(store, ledger, sharedKey); // shared miss

    // Staggered read A1 covers Phases 1 + 2.
    const sampleA1 = windowA.sampleAndVerify();
    expect(sampleA1.retainedOutputBytes).toBe(8);
    expect(sampleA1.byteBudget).toBe(budget);
    expect(sampleA1.tools).toEqual([
      { toolId: 'shared', hits: 1, misses: 2, evictions: 1, hitRate: 1 / 3 },
      { toolId: 'alpha', hits: 1, misses: 1, evictions: 0, hitRate: 0.5 },
      { toolId: 'idle', hits: 0, misses: 0, evictions: 0, hitRate: null },
    ]);

    // Phase 3: outsider (5 bytes, outside both catalogs) evicts alpha (4 bytes),
    // leaving [beta(4), outsider(5)] = 9 bytes retained across the whole store.
    runGet(store, ledger, outsiderKey); // outsider miss
    runPut(store, ledger, outsiderKey, filledBytes(5, 4)); // evicts alpha

    // Staggered read B1 covers Phases 2 + 3 (overlaps Phase 2 with A1).
    const sampleB1 = windowB.sampleAndVerify();
    expect(sampleB1.retainedOutputBytes).toBe(9);
    expect(sampleB1.byteBudget).toBe(budget);
    expect(sampleB1.tools).toEqual([
      { toolId: 'shared', hits: 0, misses: 1, evictions: 1, hitRate: 0 },
      { toolId: 'beta', hits: 0, misses: 1, evictions: 0, hitRate: 0 },
      { toolId: 'idle', hits: 0, misses: 0, evictions: 0, hitRate: null },
    ]);

    // Phase 4: idle interval for sampler B (no operations).
    const sampleB2 = windowB.sampleAndVerify();
    expect(sampleB2).toEqual({
      tools: [
        { toolId: 'shared', hits: 0, misses: 0, evictions: 0, hitRate: null },
        { toolId: 'beta', hits: 0, misses: 0, evictions: 0, hitRate: null },
        { toolId: 'idle', hits: 0, misses: 0, evictions: 0, hitRate: null },
      ],
      retainedOutputBytes: 9,
      byteBudget: budget,
    });

    // Phase 5: hit beta (refreshes recency -> [outsider(5), beta(4)]), then
    // re-insert shared (3 bytes), evicting outsider (5 bytes) -> [beta(4), shared(3)] = 7 bytes.
    runGet(store, ledger, betaKey); // beta hit
    runGet(store, ledger, alphaKey); // alpha miss (evicted by outsider in Phase 3)
    runPut(store, ledger, sharedKey, filledBytes(3, 5)); // evicts outsider

    // Staggered read A2 covers Phases 3 + 4 + 5, seeing alpha's eviction by outsider.
    const sampleA2 = windowA.sampleAndVerify();
    expect(sampleA2).toEqual({
      tools: [
        { toolId: 'shared', hits: 0, misses: 0, evictions: 0, hitRate: null },
        { toolId: 'alpha', hits: 0, misses: 1, evictions: 1, hitRate: 0 },
        { toolId: 'idle', hits: 0, misses: 0, evictions: 0, hitRate: null },
      ],
      retainedOutputBytes: 7,
      byteBudget: budget,
    });

    // Staggered read B3 covers Phase 5 only.
    const sampleB3 = windowB.sampleAndVerify();
    expect(sampleB3).toEqual({
      tools: [
        { toolId: 'shared', hits: 0, misses: 0, evictions: 0, hitRate: null },
        { toolId: 'beta', hits: 1, misses: 0, evictions: 0, hitRate: 1 },
        { toolId: 'idle', hits: 0, misses: 0, evictions: 0, hitRate: null },
      ],
      retainedOutputBytes: 7,
      byteBudget: budget,
    });

    // Final idle interval for sampler A.
    const sampleA3 = windowA.sampleAndVerify();
    expect(sampleA3).toEqual({
      tools: [
        { toolId: 'shared', hits: 0, misses: 0, evictions: 0, hitRate: null },
        { toolId: 'alpha', hits: 0, misses: 0, evictions: 0, hitRate: null },
        { toolId: 'idle', hits: 0, misses: 0, evictions: 0, hitRate: null },
      ],
      retainedOutputBytes: 7,
      byteBudget: budget,
    });

    // Earlier snapshot sampleA1 was not mutated by later samples or operations.
    expect(sampleA1.retainedOutputBytes).toBe(8);
    expect(sampleA1.tools[0]).toEqual({
      toolId: 'shared',
      hits: 1,
      misses: 2,
      evictions: 1,
      hitRate: 1 / 3,
    });

    // Reconcile both samplers' summed windows (plus initial baseline) with final report.
    windowA.reconcileWithReport(store);
    windowB.reconcileWithReport(store);

    // Full report across all tools including outsider matches the ledger.
    expect(createToolCacheReport(store, allTools)).toEqual(ledger.expectedReport(allTools));
  });

  it('proves additional samples never change eviction order', () => {
    const budget = 9;
    const observed = new MemoryToolResultStore(budget);
    const control = new MemoryToolResultStore(budget);

    const samplerA = createToolCacheIntervalSampler(observed, ['alpha', 'shared']);
    const samplerB = createToolCacheIntervalSampler(observed, ['beta', 'shared', 'outsider']);

    const alpha = makeKey('alpha', 'a');
    const shared = makeKey('shared', 'b');
    const beta = makeKey('beta', 'c');
    const outsider = makeKey('outsider', 'd');
    const pool = [alpha, shared, beta, outsider];

    const observe = () => {
      samplerA.sample();
      samplerA.sample();
      samplerB.sample();
      createToolCacheReport(observed, ['alpha', 'shared', 'beta', 'outsider']);
    };

    const steps: Array<() => void> = [
      () => {
        expect(observed.put(alpha, filledBytes(3, 1))).toBe(control.put(alpha, filledBytes(3, 1)));
      },
      () => {
        expect(observed.put(shared, filledBytes(3, 2))).toBe(
          control.put(shared, filledBytes(3, 2)),
        );
      },
      () => {
        expect(observed.put(beta, filledBytes(3, 3))).toBe(control.put(beta, filledBytes(3, 3)));
      },
      () => {
        // Refresh alpha recency so shared becomes the oldest entry.
        expect(observed.get(alpha)).toEqual(control.get(alpha));
      },
      () => {
        // Evicts shared (oldest), leaving [beta, alpha, outsider].
        expect(observed.put(outsider, filledBytes(3, 4))).toBe(
          control.put(outsider, filledBytes(3, 4)),
        );
      },
      () => {
        // Refresh beta so alpha becomes the oldest entry.
        expect(observed.get(beta)).toEqual(control.get(beta));
      },
      () => {
        // Insert oversized entry (10 bytes): refused without evicting anyone.
        expect(observed.put(shared, filledBytes(10, 9))).toBe(
          control.put(shared, filledBytes(10, 9)),
        );
      },
      () => {
        // Re-insert shared (4 bytes): evicts alpha (3) and outsider (3) in LRU order.
        expect(observed.put(shared, filledBytes(4, 5))).toBe(
          control.put(shared, filledBytes(4, 5)),
        );
      },
    ];

    observe();
    for (const step of steps) {
      step();
      observe();
      expect(observed.bytesUsed).toBe(control.bytesUsed);
    }

    // Confirm exact surviving entries and order are identical on both stores.
    const allTools = ['alpha', 'shared', 'beta', 'outsider'] as const;
    for (const candidate of pool) {
      expect(observed.get(candidate)).toEqual(control.get(candidate));
    }
    expect(createToolCacheReport(observed, allTools)).toEqual(
      createToolCacheReport(control, allTools),
    );
  });

  it('handles a zero-byte budget with staggered overlapping samplers', () => {
    const store = new MemoryToolResultStore(0);
    const ledger = new OperationLedger(0);

    const windowA = new LedgerBackedWindow(store, ledger, ['shared', 'alpha']);
    const shared = makeKey('shared', 'a');
    const alpha = makeKey('alpha', 'b');
    const outsider = makeKey('outsider', 'c');

    runGet(store, ledger, shared);
    runPut(store, ledger, shared, filledBytes(1, 1));
    runPut(store, ledger, shared, new Uint8Array(0));

    const windowB = new LedgerBackedWindow(store, ledger, ['shared', 'outsider']);

    runGet(store, ledger, alpha);
    runPut(store, ledger, alpha, filledBytes(2, 2));
    runGet(store, ledger, outsider);
    runPut(store, ledger, outsider, filledBytes(1, 3));

    const a1 = windowA.sampleAndVerify();
    expect(a1).toEqual({
      tools: [
        { toolId: 'shared', hits: 0, misses: 1, evictions: 0, hitRate: 0 },
        { toolId: 'alpha', hits: 0, misses: 1, evictions: 0, hitRate: 0 },
      ],
      retainedOutputBytes: 0,
      byteBudget: 0,
    });

    const b1 = windowB.sampleAndVerify();
    expect(b1).toEqual({
      tools: [
        { toolId: 'shared', hits: 0, misses: 0, evictions: 0, hitRate: null },
        { toolId: 'outsider', hits: 0, misses: 1, evictions: 0, hitRate: 0 },
      ],
      retainedOutputBytes: 0,
      byteBudget: 0,
    });

    // Idle interval on zero-budget store.
    windowA.sampleAndVerify();
    windowB.sampleAndVerify();

    windowA.reconcileWithReport(store);
    windowB.reconcileWithReport(store);
  });

  it('handles an entry exactly at capacity and eviction by an uncataloged tool', () => {
    const capacity = 6;
    const store = new MemoryToolResultStore(capacity);
    const ledger = new OperationLedger(capacity);

    const windowA = new LedgerBackedWindow(store, ledger, ['shared', 'alpha']);
    const alpha = makeKey('alpha', 'a');
    const shared = makeKey('shared', 'b');
    const outsider = makeKey('outsider', 'c');

    // Fill the store with one entry exactly at capacity.
    runGet(store, ledger, alpha);
    runPut(store, ledger, alpha, filledBytes(capacity, 1));
    runGet(store, ledger, alpha);

    // Start sampler B while the store is already completely full.
    const windowB = new LedgerBackedWindow(store, ledger, ['shared', 'outsider']);

    // Oversized write is refused without evicting alpha.
    runPut(store, ledger, shared, filledBytes(capacity + 1, 2));
    expect(store.bytesUsed).toBe(capacity);

    const a1 = windowA.sampleAndVerify();
    expect(a1).toEqual({
      tools: [
        { toolId: 'shared', hits: 0, misses: 0, evictions: 0, hitRate: null },
        { toolId: 'alpha', hits: 1, misses: 1, evictions: 0, hitRate: 0.5 },
      ],
      retainedOutputBytes: capacity,
      byteBudget: capacity,
    });

    // Uncataloged-in-A tool exactly at capacity evicts alpha without extra lookup for alpha.
    runPut(store, ledger, outsider, filledBytes(capacity, 3));

    const b1 = windowB.sampleAndVerify();
    expect(b1).toEqual({
      tools: [
        { toolId: 'shared', hits: 0, misses: 0, evictions: 0, hitRate: null },
        { toolId: 'outsider', hits: 0, misses: 0, evictions: 0, hitRate: null },
      ],
      retainedOutputBytes: capacity,
      byteBudget: capacity,
    });

    const a2 = windowA.sampleAndVerify();
    expect(a2).toEqual({
      tools: [
        { toolId: 'shared', hits: 0, misses: 0, evictions: 0, hitRate: null },
        { toolId: 'alpha', hits: 0, misses: 0, evictions: 1, hitRate: null },
      ],
      retainedOutputBytes: capacity,
      byteBudget: capacity,
    });

    // Confirm outsider is retained and alpha was evicted.
    runGet(store, ledger, outsider);
    runGet(store, ledger, alpha);

    windowA.sampleAndVerify();
    windowB.sampleAndVerify();

    windowA.reconcileWithReport(store);
    windowB.reconcileWithReport(store);
    expect(createToolCacheReport(store, ['shared', 'alpha', 'outsider'])).toEqual(
      ledger.expectedReport(['shared', 'alpha', 'outsider']),
    );
  });
});
