import { describe, expect, it } from 'vitest';
import {
  createToolCacheIntervalSampler,
  type ToolCacheIntervalMetrics,
} from '../src/cache-interval-metrics.js';
import { MemoryToolResultStore, type ToolResultKey } from '../src/tool-result-cache.js';

const CATALOG = ['alpha', 'beta', 'gamma', 'delta', 'idle'] as const;
const IDLE_TOOL = 'idle';
const CAPACITIES = [0, 4, 6, 8, 10, 12, 24] as const;

type Operation =
  | { readonly kind: 'get'; readonly label: string; readonly key: ToolResultKey }
  | {
      readonly kind: 'put';
      readonly label: string;
      readonly key: ToolResultKey;
      readonly output: Uint8Array;
    };

interface Phase {
  readonly name: string;
  readonly operations: readonly Operation[];
}

interface Counter {
  hits: number;
  misses: number;
  evictions: number;
}

interface SequenceEntry {
  readonly toolId: string;
  readonly output: Uint8Array;
  lastAccess: number;
}

function keyId(key: ToolResultKey): string {
  return JSON.stringify([key.tenantId, key.toolId, key.version, key.configDigest, key.blobDigest]);
}

function makeBytes(seed: number, length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let index = 0; index < length; index += 1) {
    bytes[index] = (seed * 31 + index * 17) & 0xff;
  }
  return bytes;
}

/**
 * Independent LRU reference model ordered by monotonic last-access sequence
 * numbers rather than Map insertion order.
 */
class SequenceReferenceCache {
  private readonly entries = new Map<string, SequenceEntry>();
  private readonly totals = new Map<string, Counter>();
  private previous = new Map<string, Counter>();
  private sequence = 0;
  private used = 0;

  constructor(readonly byteBudget: number) {}

  get bytesUsed(): number {
    return this.used;
  }

  private counter(toolId: string): Counter {
    let value = this.totals.get(toolId);
    if (!value) {
      value = { hits: 0, misses: 0, evictions: 0 };
      this.totals.set(toolId, value);
    }
    return value;
  }

  metrics(toolId: string): Counter {
    const value = this.totals.get(toolId);
    return value ? { ...value } : { hits: 0, misses: 0, evictions: 0 };
  }

  get(key: ToolResultKey): Uint8Array | undefined {
    const id = keyId(key);
    const entry = this.entries.get(id);
    if (!entry) {
      this.counter(key.toolId).misses += 1;
      return undefined;
    }
    this.counter(key.toolId).hits += 1;
    this.sequence += 1;
    entry.lastAccess = this.sequence;
    return entry.output.slice();
  }

  put(key: ToolResultKey, output: Uint8Array): boolean {
    if (output.byteLength === 0 || output.byteLength > this.byteBudget) {
      return false;
    }
    const copy = new Uint8Array(output.buffer, output.byteOffset, output.byteLength).slice();
    const id = keyId(key);
    const existing = this.entries.get(id);
    if (existing) {
      this.entries.delete(id);
      this.used -= existing.output.byteLength;
    }
    while (this.used + copy.byteLength > this.byteBudget) {
      let victimId: string | undefined;
      let victimEntry: SequenceEntry | undefined;
      for (const [candidateId, candidate] of this.entries) {
        if (!victimEntry || candidate.lastAccess < victimEntry.lastAccess) {
          victimId = candidateId;
          victimEntry = candidate;
        }
      }
      if (!victimId || !victimEntry) {
        throw new Error('Reference sequence cache accounting error');
      }
      this.entries.delete(victimId);
      this.used -= victimEntry.output.byteLength;
      this.counter(victimEntry.toolId).evictions += 1;
    }
    this.sequence += 1;
    this.entries.set(id, {
      toolId: key.toolId,
      output: copy,
      lastAccess: this.sequence,
    });
    this.used += copy.byteLength;
    return true;
  }

  sample(catalog: readonly string[]): ToolCacheIntervalMetrics {
    const nextPrevious = new Map<string, Counter>();
    const tools = catalog.map((toolId) => {
      const current = this.metrics(toolId);
      const prev = this.previous.get(toolId) ?? { hits: 0, misses: 0, evictions: 0 };
      const hits = current.hits - prev.hits;
      const misses = current.misses - prev.misses;
      const evictions = current.evictions - prev.evictions;
      const lookups = hits + misses;
      nextPrevious.set(toolId, current);
      return {
        toolId,
        hits,
        misses,
        evictions,
        hitRate: lookups === 0 ? null : hits / lookups,
      };
    });
    this.previous = nextPrevious;
    return {
      tools,
      retainedOutputBytes: this.used,
      byteBudget: this.byteBudget,
    };
  }
}

const CONFIG_A = 'a'.repeat(64);
const CONFIG_B = 'b'.repeat(64);

const KEYS = {
  alphaSmall: {
    tenantId: 'tenant-a',
    toolId: 'alpha',
    version: '1.0.0',
    configDigest: CONFIG_A,
    blobDigest: '1'.repeat(64),
  },
  beta: {
    tenantId: 'tenant-a',
    toolId: 'beta',
    version: '1.0.0',
    configDigest: CONFIG_A,
    blobDigest: '2'.repeat(64),
  },
  gamma: {
    tenantId: 'tenant-a',
    toolId: 'gamma',
    version: '1.0.0',
    configDigest: CONFIG_B,
    blobDigest: '3'.repeat(64),
  },
  delta: {
    tenantId: 'tenant-b',
    toolId: 'delta',
    version: '1.1.0',
    configDigest: CONFIG_A,
    blobDigest: '4'.repeat(64),
  },
  alphaBig: {
    tenantId: 'tenant-a',
    toolId: 'alpha',
    version: '1.0.0',
    configDigest: CONFIG_B,
    blobDigest: '5'.repeat(64),
  },
  betaBig: {
    tenantId: 'tenant-b',
    toolId: 'beta',
    version: '1.1.0',
    configDigest: CONFIG_B,
    blobDigest: '6'.repeat(64),
  },
} as const satisfies Record<string, ToolResultKey>;

const KEY_POOL: readonly ToolResultKey[] = [
  KEYS.alphaSmall,
  KEYS.beta,
  KEYS.gamma,
  KEYS.delta,
  KEYS.alphaBig,
  KEYS.betaBig,
];

const WORKLOAD_PHASES: readonly Phase[] = [
  {
    name: 'seed-and-initial-misses',
    operations: [
      { kind: 'get', label: 'miss-alpha-small', key: KEYS.alphaSmall },
      { kind: 'put', label: 'put-alpha-small-1b', key: KEYS.alphaSmall, output: makeBytes(1, 1) },
      { kind: 'put', label: 'put-beta-2b', key: KEYS.beta, output: makeBytes(2, 2) },
      { kind: 'put', label: 'put-gamma-3b', key: KEYS.gamma, output: makeBytes(3, 3) },
      { kind: 'put', label: 'put-delta-2b', key: KEYS.delta, output: makeBytes(4, 2) },
    ],
  },
  {
    name: 'refresh-small-entry',
    operations: [
      { kind: 'get', label: 'read-alpha-small', key: KEYS.alphaSmall },
      { kind: 'get', label: 'miss-alpha-big', key: KEYS.alphaBig },
      { kind: 'get', label: 'read-beta', key: KEYS.beta },
    ],
  },
  {
    name: 'variable-size-replacements',
    operations: [
      { kind: 'put', label: 'replace-beta-grow-3b', key: KEYS.beta, output: makeBytes(5, 3) },
      { kind: 'put', label: 'replace-beta-shrink-1b', key: KEYS.beta, output: makeBytes(6, 1) },
      { kind: 'get', label: 'read-beta-after-shrink', key: KEYS.beta },
      { kind: 'get', label: 'read-alpha-small-after-beta', key: KEYS.alphaSmall },
    ],
  },
  {
    name: 'oversized-refused-replacements',
    operations: [
      {
        kind: 'put',
        label: 'replace-beta-oversized-25b',
        key: KEYS.beta,
        output: makeBytes(7, 25),
      },
      { kind: 'put', label: 'replace-gamma-empty-0b', key: KEYS.gamma, output: new Uint8Array(0) },
      { kind: 'get', label: 'verify-beta-unchanged', key: KEYS.beta },
      { kind: 'get', label: 'verify-gamma-unchanged', key: KEYS.gamma },
      { kind: 'get', label: 'verify-alpha-small-unchanged', key: KEYS.alphaSmall },
    ],
  },
  {
    name: 'multi-victim-eviction',
    operations: [
      { kind: 'put', label: 'put-alpha-big-7b', key: KEYS.alphaBig, output: makeBytes(8, 7) },
      { kind: 'get', label: 'check-alpha-small-after-big', key: KEYS.alphaSmall },
      { kind: 'get', label: 'check-beta-after-big', key: KEYS.beta },
      { kind: 'get', label: 'check-gamma-after-big', key: KEYS.gamma },
      { kind: 'get', label: 'check-delta-after-big', key: KEYS.delta },
      { kind: 'get', label: 'check-alpha-big', key: KEYS.alphaBig },
    ],
  },
  {
    name: 'idle-phase',
    operations: [],
  },
  {
    name: 'secondary-burst-and-drain',
    operations: [
      { kind: 'put', label: 'put-beta-big-4b', key: KEYS.betaBig, output: makeBytes(9, 4) },
      { kind: 'get', label: 'drain-alpha-small', key: KEYS.alphaSmall },
      { kind: 'get', label: 'drain-beta', key: KEYS.beta },
      { kind: 'get', label: 'drain-gamma', key: KEYS.gamma },
      { kind: 'get', label: 'drain-delta', key: KEYS.delta },
      { kind: 'get', label: 'drain-alpha-big', key: KEYS.alphaBig },
      { kind: 'get', label: 'drain-beta-big', key: KEYS.betaBig },
    ],
  },
];

function replayWorkload(capacity: number): ToolCacheIntervalMetrics[] {
  const store = new MemoryToolResultStore(capacity);
  const reference = new SequenceReferenceCache(capacity);
  const sampler = createToolCacheIntervalSampler(store, CATALOG);
  const phaseSamples: ToolCacheIntervalMetrics[] = [];

  for (const phase of WORKLOAD_PHASES) {
    const previousBytes = store.bytesUsed;

    for (const op of phase.operations) {
      if (op.kind === 'get') {
        const actual = store.get(op.key);
        const expected = reference.get(op.key);
        expect(actual, `capacity=${capacity} phase=${phase.name} op=${op.label}`).toEqual(expected);
        // Mutating the returned copy must not affect stored bytes.
        if (actual && actual.byteLength > 0) {
          actual[0] = (actual[0] ?? 0) ^ 0xff;
        }
      } else {
        const actual = store.put(op.key, op.output);
        const expected = reference.put(op.key, op.output);
        expect(actual, `capacity=${capacity} phase=${phase.name} op=${op.label}`).toBe(expected);
      }

      expect(store.bytesUsed, `capacity=${capacity} phase=${phase.name} op=${op.label}`).toBe(
        reference.bytesUsed,
      );
      expect(store.bytesUsed).toBeLessThanOrEqual(store.byteBudget);
    }

    const actualSample = sampler.sample();
    const expectedSample = reference.sample(CATALOG);
    expect(actualSample, `capacity=${capacity} phase=${phase.name} sample`).toEqual(expectedSample);

    for (const toolId of CATALOG) {
      expect(
        store.metrics(toolId),
        `capacity=${capacity} phase=${phase.name} cumulative=${toolId}`,
      ).toEqual(reference.metrics(toolId));
    }

    const idleEntry = actualSample.tools.find((entry) => entry.toolId === IDLE_TOOL);
    expect(idleEntry).toEqual({
      toolId: IDLE_TOOL,
      hits: 0,
      misses: 0,
      evictions: 0,
      hitRate: null,
    });

    if (phase.operations.length === 0) {
      expect(actualSample.retainedOutputBytes).toBe(previousBytes);
      for (const entry of actualSample.tools) {
        expect(entry).toEqual({
          toolId: entry.toolId,
          hits: 0,
          misses: 0,
          evictions: 0,
          hitRate: null,
        });
      }
    }

    phaseSamples.push(actualSample);
  }

  return phaseSamples;
}

describe('tool cache byte-budget sweep', () => {
  it.each(CAPACITIES)(
    'agrees with the last-access sequence reference across all phases at capacity %i',
    (capacity) => {
      replayWorkload(capacity);
    },
  );

  it('refuses every write and retains zero bytes at zero capacity', () => {
    const samples = replayWorkload(0);
    for (const sample of samples) {
      expect(sample.byteBudget).toBe(0);
      expect(sample.retainedOutputBytes).toBe(0);
      for (const entry of sample.tools) {
        expect(entry.hits).toBe(0);
        expect(entry.evictions).toBe(0);
        if (entry.misses === 0) {
          expect(entry.hitRate).toBeNull();
        } else {
          expect(entry.hitRate).toBe(0);
        }
      }
    }
  });

  it('keeps a recently accessed small entry and attributes multi-tool evictions to victims at capacity 8', () => {
    const samples = replayWorkload(8);
    const oversizedPhase = samples[3];
    const multiVictimPhase = samples[4];
    expect(oversizedPhase).toBeDefined();
    expect(multiVictimPhase).toBeDefined();

    // Oversized replacement must not evict survivors.
    expect(oversizedPhase?.tools.reduce((sum, entry) => sum + entry.evictions, 0)).toBe(0);
    expect(oversizedPhase?.retainedOutputBytes).toBe(4);

    // Writing the 7-byte alpha entry evicts older delta and beta entries in one write.
    const evictedTools = multiVictimPhase?.tools.filter((entry) => entry.evictions > 0) ?? [];
    expect(evictedTools.map((entry) => entry.toolId).sort()).toEqual(['beta', 'delta']);
    expect(multiVictimPhase?.tools.reduce((sum, entry) => sum + entry.evictions, 0)).toBe(2);

    // The recently accessed small alpha entry survives the multi-victim write while delta and beta miss.
    const alphaPhase = multiVictimPhase?.tools.find((entry) => entry.toolId === 'alpha');
    const betaPhase = multiVictimPhase?.tools.find((entry) => entry.toolId === 'beta');
    const deltaPhase = multiVictimPhase?.tools.find((entry) => entry.toolId === 'delta');
    expect(alphaPhase?.hits).toBe(2);
    expect(alphaPhase?.misses).toBe(0);
    expect(alphaPhase?.hitRate).toBe(1);
    expect(betaPhase?.misses).toBe(1);
    expect(deltaPhase?.misses).toBe(1);
  });

  it('replays the same trace cleanly when capacity changes between separate replays', () => {
    const replayOrder = [12, 6, 8, 0, 24] as const;
    for (const capacity of replayOrder) {
      const samples = replayWorkload(capacity);
      expect(samples).toHaveLength(WORKLOAD_PHASES.length);
      for (const sample of samples) {
        expect(sample.byteBudget).toBe(capacity);
        expect(sample.retainedOutputBytes).toBeLessThanOrEqual(capacity);
      }
    }
  });

  it('never alters recency or eviction order when sampling between operations', () => {
    const observed = new MemoryToolResultStore(8);
    const control = new MemoryToolResultStore(8);
    const sampler = createToolCacheIntervalSampler(observed, CATALOG);

    const applyBoth = (op: Operation): void => {
      if (op.kind === 'get') {
        expect(observed.get(op.key)).toEqual(control.get(op.key));
      } else {
        expect(observed.put(op.key, op.output)).toBe(control.put(op.key, op.output));
      }
      expect(observed.bytesUsed).toBe(control.bytesUsed);
    };

    for (const phase of WORKLOAD_PHASES) {
      for (const op of phase.operations) {
        // Extra idle samples before each operation must not touch recency.
        sampler.sample();
        applyBoth(op);
      }
      sampler.sample();
      sampler.sample();
    }

    for (const key of KEY_POOL) {
      expect(observed.get(key)).toEqual(control.get(key));
    }
    for (const toolId of CATALOG) {
      expect(observed.metrics(toolId)).toEqual(control.metrics(toolId));
    }
  });
});
