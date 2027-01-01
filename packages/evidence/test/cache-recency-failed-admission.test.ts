import { describe, expect, it, vi } from 'vitest';
import { createToolCacheReport, type ToolCacheReport } from '../src/tool-cache-report.js';
import {
  MemoryToolResultStore,
  getOrExecuteToolResult,
  type ToolExecutionResult,
  type ToolResultKey,
} from '../src/tool-result-cache.js';

const CATALOG = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'idle'] as const;
type ToolId = (typeof CATALOG)[number];

interface OracleEntry {
  readonly id: string;
  readonly toolId: ToolId;
  readonly output: Uint8Array;
}

interface OracleCounter {
  hits: number;
  misses: number;
  evictions: number;
}

interface CheckpointSnapshot {
  readonly label: string;
  readonly report: ToolCacheReport;
  readonly evictionDeltas: Readonly<Record<ToolId, number>>;
}

function makeKey(toolId: ToolId, blob: string, version = '1.0.0'): ToolResultKey {
  return {
    tenantId: 'tenant-recency',
    toolId,
    version,
    configDigest: 'a'.repeat(64),
    blobDigest: blob.repeat(64),
  };
}

function viewBytes(output: Uint8Array): Uint8Array {
  return new Uint8Array(output.buffer, output.byteOffset, output.byteLength).slice();
}

function makeOffsetBuffer(payload: readonly number[], prefix = 3, suffix = 4): Uint8Array {
  const backing = Buffer.alloc(prefix + payload.length + suffix, 0xee);
  payload.forEach((value, index) => {
    backing[prefix + index] = value;
  });
  return backing.subarray(prefix, prefix + payload.length);
}

function makeOffsetUint8Array(payload: readonly number[], prefix = 2, suffix = 5): Uint8Array {
  const backing = new Uint8Array(prefix + payload.length + suffix).fill(0xdd);
  payload.forEach((value, index) => {
    backing[prefix + index] = value;
  });
  return new Uint8Array(backing.buffer, prefix, payload.length);
}

/** Independent small array-backed LRU oracle ordered oldest (0) to newest (length - 1). */
class RecencyOracle {
  private readonly entries: OracleEntry[] = [];
  private readonly counters = new Map<ToolId, OracleCounter>();
  private readonly executions = new Map<string, number>();
  private previousEvictions = new Map<ToolId, number>();
  bytesUsed = 0;

  constructor(readonly byteBudget: number) {
    for (const toolId of CATALOG) {
      this.counters.set(toolId, { hits: 0, misses: 0, evictions: 0 });
      this.previousEvictions.set(toolId, 0);
    }
  }

  private keyId(key: ToolResultKey): string {
    return `${key.tenantId}\0${key.toolId}\0${key.version}\0${key.configDigest}\0${key.blobDigest}`;
  }

  private counter(toolId: ToolId): OracleCounter {
    const value = this.counters.get(toolId);
    if (!value) throw new Error(`Unknown tool ID in oracle: ${toolId}`);
    return value;
  }

  executionCount(key: ToolResultKey): number {
    return this.executions.get(this.keyId(key)) ?? 0;
  }

  recordGet(key: ToolResultKey): Uint8Array | undefined {
    const id = this.keyId(key);
    const index = this.entries.findIndex((entry) => entry.id === id);
    if (index === -1) {
      this.counter(key.toolId as ToolId).misses += 1;
      return undefined;
    }
    const [entry] = this.entries.splice(index, 1);
    if (!entry) throw new Error('Oracle lookup error');
    this.entries.push(entry);
    this.counter(key.toolId as ToolId).hits += 1;
    return viewBytes(entry.output);
  }

  recordPut(key: ToolResultKey, output: Uint8Array): boolean {
    if (output.byteLength === 0 || output.byteLength > this.byteBudget) {
      return false;
    }
    const copy = viewBytes(output);
    const id = this.keyId(key);
    const existingIndex = this.entries.findIndex((entry) => entry.id === id);
    if (existingIndex !== -1) {
      const [removed] = this.entries.splice(existingIndex, 1);
      if (removed) this.bytesUsed -= removed.output.byteLength;
    }
    while (this.bytesUsed + copy.byteLength > this.byteBudget) {
      const oldest = this.entries.shift();
      if (!oldest) throw new Error('Oracle accounting error');
      this.bytesUsed -= oldest.output.byteLength;
      this.counter(oldest.toolId).evictions += 1;
    }
    this.entries.push({ id, toolId: key.toolId as ToolId, output: copy });
    this.bytesUsed += copy.byteLength;
    return true;
  }

  recordExecution(key: ToolResultKey): void {
    const id = this.keyId(key);
    this.executions.set(id, (this.executions.get(id) ?? 0) + 1);
  }

  report(): ToolCacheReport {
    return {
      tools: CATALOG.map((toolId) => {
        const { hits, misses, evictions } = this.counter(toolId);
        const lookups = hits + misses;
        return {
          toolId,
          hits,
          misses,
          evictions,
          hitRate: lookups === 0 ? null : hits / lookups,
        };
      }),
      retainedOutputBytes: this.bytesUsed,
      byteBudget: this.byteBudget,
    };
  }

  survivorIds(): readonly string[] {
    return this.entries.map((entry) => entry.id);
  }

  checkpoint(
    label: string,
    store: MemoryToolResultStore,
    expectedEvictionDeltas: Partial<Record<ToolId, number>>,
  ): CheckpointSnapshot {
    const expected = this.report();
    const actual = createToolCacheReport(store, CATALOG);

    expect(store.bytesUsed, `${label}: bytesUsed`).toBe(this.bytesUsed);
    expect(store.bytesUsed, `${label}: within budget`).toBeLessThanOrEqual(store.byteBudget);
    expect(store.byteBudget, `${label}: byteBudget`).toBe(this.byteBudget);
    expect(actual, `${label}: projected report`).toEqual(expected);

    const deltas = {} as Record<ToolId, number>;
    for (const toolId of CATALOG) {
      const prev = this.previousEvictions.get(toolId) ?? 0;
      const curr = this.counter(toolId).evictions;
      const delta = curr - prev;
      deltas[toolId] = delta;
      this.previousEvictions.set(toolId, curr);
      expect(delta, `${label}: eviction delta for ${toolId}`).toBe(
        expectedEvictionDeltas[toolId] ?? 0,
      );
    }

    return { label, report: actual, evictionDeltas: deltas };
  }
}

async function runWithOracle(
  store: MemoryToolResultStore,
  oracle: RecencyOracle,
  key: ToolResultKey,
  produce: () => ToolExecutionResult,
  execCounts: Map<string, number>,
): Promise<ToolExecutionResult> {
  const countKey = `${key.toolId}:${key.blobDigest[0]}`;
  const execute = vi.fn(async () => {
    execCounts.set(countKey, (execCounts.get(countKey) ?? 0) + 1);
    return produce();
  });

  const actual = await getOrExecuteToolResult(store, key, execute);
  const oracleCached = oracle.recordGet(key);

  if (oracleCached !== undefined) {
    expect(execute).not.toHaveBeenCalled();
    expect(actual).toEqual({ status: 'succeeded', output: oracleCached });
  } else {
    expect(execute).toHaveBeenCalledOnce();
    oracle.recordExecution(key);
    const produced = produce();
    expect(actual).toEqual(produced);
    if (produced.status === 'succeeded') {
      oracle.recordPut(key, produced.output);
    }
  }

  expect(execCounts.get(countKey) ?? 0).toBe(oracle.executionCount(key));
  return actual;
}

describe('cache recency across failed admissions', () => {
  it('reconciles hit promotion, failed miss, rejected oversized replacement, and multi-eviction insertion', async () => {
    const store = new MemoryToolResultStore(10);
    const oracle = new RecencyOracle(10);
    const execCounts = new Map<string, number>();

    const alpha1 = makeKey('alpha', '1');
    const beta1 = makeKey('beta', '2');
    const gamma1 = makeKey('gamma', '3');
    const delta1 = makeKey('delta', '4');
    const epsilon1 = makeKey('epsilon', '5');
    const epsilon2 = makeKey('epsilon', '6');
    const epsilon3 = makeKey('epsilon', '7');

    const alphaPayload = [11, 12, 13];
    const betaPayload = [21, 22];
    const gammaPayload = [31, 32];
    const deltaPayload = [41, 42, 43];
    const epsilonPayload = [51, 52, 53, 54, 55, 56];

    const cp0 = oracle.checkpoint('empty', store, {});
    expect(cp0.report.tools.every((entry) => entry.hitRate === null)).toBe(true);

    // Warm the store to exact 10-byte capacity using offset byte views.
    await runWithOracle(
      store,
      oracle,
      alpha1,
      () => ({ status: 'succeeded', output: makeOffsetBuffer(alphaPayload) }),
      execCounts,
    );
    await runWithOracle(
      store,
      oracle,
      beta1,
      () => ({ status: 'succeeded', output: makeOffsetUint8Array(betaPayload) }),
      execCounts,
    );
    await runWithOracle(
      store,
      oracle,
      gamma1,
      () => ({ status: 'succeeded', output: makeOffsetBuffer(gammaPayload) }),
      execCounts,
    );
    await runWithOracle(
      store,
      oracle,
      delta1,
      () => ({ status: 'succeeded', output: makeOffsetUint8Array(deltaPayload) }),
      execCounts,
    );
    const cp1 = oracle.checkpoint('warm-full', store, {});
    expect(cp1.report.retainedOutputBytes).toBe(10);

    // Successful hit promotes the oldest entry (alpha1) to MRU.
    // Order becomes: [beta1(2), gamma1(2), delta1(3), alpha1(3)].
    const alphaHit = await runWithOracle(
      store,
      oracle,
      alpha1,
      () => ({ status: 'succeeded', output: makeOffsetBuffer([99, 98, 97]) }),
      execCounts,
    );
    expect(alphaHit).toEqual({ status: 'succeeded', output: Uint8Array.from(alphaPayload) });
    const cp2 = oracle.checkpoint('after-hit-promotion', store, {});
    expect(cp2.report.tools.find((entry) => entry.toolId === 'alpha')?.hitRate).toBe(0.5);

    // Failed miss does not store anything or change LRU order.
    const failedMiss = await runWithOracle(
      store,
      oracle,
      epsilon1,
      () => ({ status: 'failed' }),
      execCounts,
    );
    expect(failedMiss).toEqual({ status: 'failed' });
    oracle.checkpoint('after-failed-miss', store, {});

    // Rejected oversized replacement of the oldest warm entry (beta1) via an offset view.
    const oversizedReplacement = makeOffsetBuffer(
      [70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80],
      4,
      3,
    );
    expect(store.put(beta1, oversizedReplacement)).toBe(false);
    expect(oracle.recordPut(beta1, oversizedReplacement)).toBe(false);
    oracle.checkpoint('after-oversized-replacement', store, {});

    // Rejected oversized miss through getOrExecuteToolResult leaves existing entries intact.
    const oversizedMissPayload = [61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71];
    const oversizedMiss = await runWithOracle(
      store,
      oracle,
      epsilon2,
      () => ({ status: 'succeeded', output: makeOffsetUint8Array(oversizedMissPayload, 3, 2) }),
      execCounts,
    );
    expect(oversizedMiss).toEqual({
      status: 'succeeded',
      output: Uint8Array.from(oversizedMissPayload),
    });
    oracle.checkpoint('after-oversized-miss', store, {});

    // Valid 6-byte offset-view insertion forces three evictions: beta1 (2), gamma1 (2), delta1 (3).
    // Survivors: [alpha1(3), epsilon3(6)], retainedOutputBytes = 9.
    await runWithOracle(
      store,
      oracle,
      epsilon3,
      () => ({ status: 'succeeded', output: makeOffsetBuffer(epsilonPayload, 5, 5) }),
      execCounts,
    );
    const cp5 = oracle.checkpoint('after-multi-eviction', store, {
      beta: 1,
      gamma: 1,
      delta: 1,
    });
    expect(cp5.report.retainedOutputBytes).toBe(9);
    expect(oracle.survivorIds()).toHaveLength(2);

    // Confirm survivors via hits without execution.
    const alphaSurvive = await runWithOracle(
      store,
      oracle,
      alpha1,
      () => ({ status: 'succeeded', output: Uint8Array.from([1, 2, 3]) }),
      execCounts,
    );
    expect(alphaSurvive).toEqual({ status: 'succeeded', output: Uint8Array.from(alphaPayload) });
    const epsilonSurvive = await runWithOracle(
      store,
      oracle,
      epsilon3,
      () => ({ status: 'succeeded', output: Uint8Array.from([1, 2, 3, 4, 5, 6]) }),
      execCounts,
    );
    expect(epsilonSurvive).toEqual({
      status: 'succeeded',
      output: Uint8Array.from(epsilonPayload),
    });

    // Confirm evicted entries miss and re-execute (using failed executions so we do not perturb survivors).
    for (const evicted of [beta1, gamma1, delta1]) {
      const result = await runWithOracle(
        store,
        oracle,
        evicted,
        () => ({ status: 'failed' }),
        execCounts,
      );
      expect(result).toEqual({ status: 'failed' });
    }

    const finalCp = oracle.checkpoint('after-survivor-probes', store, {});
    expect(finalCp.report.tools).toEqual([
      { toolId: 'alpha', hits: 2, misses: 1, evictions: 0, hitRate: 2 / 3 },
      { toolId: 'beta', hits: 0, misses: 2, evictions: 1, hitRate: 0 },
      { toolId: 'gamma', hits: 0, misses: 2, evictions: 1, hitRate: 0 },
      { toolId: 'delta', hits: 0, misses: 2, evictions: 1, hitRate: 0 },
      { toolId: 'epsilon', hits: 1, misses: 3, evictions: 0, hitRate: 1 / 4 },
      { toolId: 'idle', hits: 0, misses: 0, evictions: 0, hitRate: null },
    ]);

    expect(execCounts.get('alpha:1')).toBe(1);
    expect(execCounts.get('epsilon:7')).toBe(1);
    expect(execCounts.get('beta:2')).toBe(2);
    expect(execCounts.get('gamma:3')).toBe(2);
    expect(execCounts.get('delta:4')).toBe(2);
  });

  it('preserves both the old payload and prior recency after a rejected oversized replacement', async () => {
    const oldestKey = makeKey('alpha', 'a');
    const middleKey = makeKey('beta', 'b');
    const newestKey = makeKey('gamma', 'c');
    const incomingKey = makeKey('delta', 'd');

    const oldestPayload = [1, 2, 3, 4];
    const middlePayload = [5, 6, 7];
    const newestPayload = [8, 9, 10];
    const oversized = makeOffsetBuffer([21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31], 2, 2);
    const empty = makeOffsetUint8Array([], 2, 2);

    const seedStore = async (store: MemoryToolResultStore, oracle: RecencyOracle) => {
      const execCounts = new Map<string, number>();
      await runWithOracle(
        store,
        oracle,
        oldestKey,
        () => ({ status: 'succeeded', output: makeOffsetBuffer(oldestPayload) }),
        execCounts,
      );
      await runWithOracle(
        store,
        oracle,
        middleKey,
        () => ({ status: 'succeeded', output: makeOffsetUint8Array(middlePayload) }),
        execCounts,
      );
      await runWithOracle(
        store,
        oracle,
        newestKey,
        () => ({ status: 'succeeded', output: makeOffsetBuffer(newestPayload) }),
        execCounts,
      );
      expect(store.put(oldestKey, oversized)).toBe(false);
      expect(oracle.recordPut(oldestKey, oversized)).toBe(false);
      expect(store.put(oldestKey, empty)).toBe(false);
      expect(oracle.recordPut(oldestKey, empty)).toBe(false);
      oracle.checkpoint('seeded-after-refusals', store, {});
      return execCounts;
    };

    // Branch A verifies the rejected replacement preserved the exact old payload.
    const payloadStore = new MemoryToolResultStore(10);
    const payloadOracle = new RecencyOracle(10);
    const payloadCounts = await seedStore(payloadStore, payloadOracle);
    const readBack = await runWithOracle(
      payloadStore,
      payloadOracle,
      oldestKey,
      () => ({ status: 'failed' }),
      payloadCounts,
    );
    expect(readBack).toEqual({ status: 'succeeded', output: Uint8Array.from(oldestPayload) });
    expect(payloadCounts.get('alpha:a')).toBe(1);
    payloadOracle.checkpoint('payload-preserved', payloadStore, {});

    // Branch B does not read oldestKey before inserting incomingKey, proving its recency stayed oldest.
    const recencyStore = new MemoryToolResultStore(10);
    const recencyOracle = new RecencyOracle(10);
    const recencyCounts = await seedStore(recencyStore, recencyOracle);
    await runWithOracle(
      recencyStore,
      recencyOracle,
      incomingKey,
      () => ({ status: 'succeeded', output: makeOffsetBuffer([41, 42, 43, 44]) }),
      recencyCounts,
    );
    recencyOracle.checkpoint('evicted-oldest-only', recencyStore, { alpha: 1 });

    // middleKey and newestKey still hit without re-executing; oldestKey misses and re-executes.
    expect(
      await runWithOracle(
        recencyStore,
        recencyOracle,
        middleKey,
        () => ({ status: 'failed' }),
        recencyCounts,
      ),
    ).toEqual({ status: 'succeeded', output: Uint8Array.from(middlePayload) });
    expect(
      await runWithOracle(
        recencyStore,
        recencyOracle,
        newestKey,
        () => ({ status: 'failed' }),
        recencyCounts,
      ),
    ).toEqual({ status: 'succeeded', output: Uint8Array.from(newestPayload) });
    expect(
      await runWithOracle(
        recencyStore,
        recencyOracle,
        oldestKey,
        () => ({ status: 'failed' }),
        recencyCounts,
      ),
    ).toEqual({ status: 'failed' });

    expect(recencyCounts.get('alpha:a')).toBe(2);
    expect(recencyCounts.get('beta:b')).toBe(1);
    expect(recencyCounts.get('gamma:c')).toBe(1);
    recencyOracle.checkpoint('recency-preserved', recencyStore, {});
  });

  it('enforces the zero-budget control across valid, failed, empty, and offset-view admissions', async () => {
    const store = new MemoryToolResultStore(0);
    const oracle = new RecencyOracle(0);
    const execCounts = new Map<string, number>();

    const alpha1 = makeKey('alpha', '1');
    const beta1 = makeKey('beta', '2');
    const gamma1 = makeKey('gamma', '3');

    oracle.checkpoint('zero-empty', store, {});

    await runWithOracle(
      store,
      oracle,
      alpha1,
      () => ({ status: 'succeeded', output: makeOffsetBuffer([1]) }),
      execCounts,
    );
    await runWithOracle(store, oracle, beta1, () => ({ status: 'failed' }), execCounts);
    await runWithOracle(
      store,
      oracle,
      gamma1,
      () => ({ status: 'succeeded', output: makeOffsetUint8Array([]) }),
      execCounts,
    );
    // Repeated lookup for alpha1 must miss and execute a second time.
    await runWithOracle(
      store,
      oracle,
      alpha1,
      () => ({ status: 'succeeded', output: makeOffsetBuffer([2]) }),
      execCounts,
    );

    const cp = oracle.checkpoint('zero-final', store, {});
    expect(cp.report).toEqual({
      tools: [
        { toolId: 'alpha', hits: 0, misses: 2, evictions: 0, hitRate: 0 },
        { toolId: 'beta', hits: 0, misses: 1, evictions: 0, hitRate: 0 },
        { toolId: 'gamma', hits: 0, misses: 1, evictions: 0, hitRate: 0 },
        { toolId: 'delta', hits: 0, misses: 0, evictions: 0, hitRate: null },
        { toolId: 'epsilon', hits: 0, misses: 0, evictions: 0, hitRate: null },
        { toolId: 'idle', hits: 0, misses: 0, evictions: 0, hitRate: null },
      ],
      retainedOutputBytes: 0,
      byteBudget: 0,
    });
    expect(execCounts.get('alpha:1')).toBe(2);
    expect(execCounts.get('beta:2')).toBe(1);
    expect(execCounts.get('gamma:3')).toBe(1);
  });

  it('snapshots offset byte views so backing mutations cannot corrupt retained entries', async () => {
    const store = new MemoryToolResultStore(4);
    const oracle = new RecencyOracle(4);
    const alpha1 = makeKey('alpha', '8');
    const beta1 = makeKey('beta', '9');

    const backing = Buffer.from([0xaa, 10, 20, 30, 0xbb]);
    const view = backing.subarray(1, 4);

    await getOrExecuteToolResult(store, alpha1, async () => ({
      status: 'succeeded',
      output: view,
    }));
    oracle.recordGet(alpha1);
    oracle.recordExecution(alpha1);
    oracle.recordPut(alpha1, view);

    // Mutate the caller's backing array after insertion.
    backing.fill(0xff);

    // A 1-byte offset view fits alongside the 3-byte retained slice (exact 4-byte budget).
    const smallBacking = new Uint8Array([0x99, 40, 0x88]);
    const smallView = new Uint8Array(smallBacking.buffer, 1, 1);
    await getOrExecuteToolResult(store, beta1, async () => ({
      status: 'succeeded',
      output: smallView,
    }));
    oracle.recordGet(beta1);
    oracle.recordExecution(beta1);
    oracle.recordPut(beta1, smallView);
    smallBacking.fill(0x00);

    oracle.checkpoint('offset-snapshot-full', store, {});

    const alphaHit = await getOrExecuteToolResult(store, alpha1, async () => ({
      status: 'failed',
    }));
    oracle.recordGet(alpha1);
    expect(alphaHit).toEqual({ status: 'succeeded', output: Uint8Array.from([10, 20, 30]) });

    const betaHit = await getOrExecuteToolResult(store, beta1, async () => ({
      status: 'failed',
    }));
    oracle.recordGet(beta1);
    expect(betaHit).toEqual({ status: 'succeeded', output: Uint8Array.from([40]) });

    oracle.checkpoint('offset-snapshot-hits', store, {});
  });
});
