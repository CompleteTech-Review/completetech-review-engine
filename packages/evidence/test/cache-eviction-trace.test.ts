import { describe, expect, it } from 'vitest';
import { createToolCacheReport, type ToolCacheReport } from '../src/tool-cache-report.js';
import { MemoryToolResultStore, type ToolResultKey } from '../src/tool-result-cache.js';

type Tenant = 'tenant-alpha' | 'tenant-beta' | 'tenant-gamma';
const ACTIVE_TOOLS = ['lint', 'scan', 'audit'] as const;
const IDLE_TOOL = 'idle-tool';
const REPORT_TOOLS = [...ACTIVE_TOOLS, IDLE_TOOL] as const;
type Version = '1.0.0' | '1.1.0';
const CONFIGS = ['a'.repeat(64), 'b'.repeat(64)] as const;
const BLOBS = ['1'.repeat(64), '2'.repeat(64), '3'.repeat(64)] as const;

type Operation =
  | { readonly kind: 'get'; readonly key: ToolResultKey }
  | { readonly kind: 'put'; readonly key: ToolResultKey; readonly output: Uint8Array };

interface ReferenceEntry {
  readonly id: string;
  readonly toolId: string;
  readonly output: Uint8Array;
}

interface ReferenceCounter {
  hits: number;
  misses: number;
  evictions: number;
}

/** Independent small LRU model backed by a plain array (oldest at index 0). */
class ReferenceCacheModel {
  private readonly entries: ReferenceEntry[] = [];
  private readonly counters = new Map<string, ReferenceCounter>();
  bytesUsed = 0;

  constructor(readonly byteBudget: number) {}

  private keyId(key: ToolResultKey): string {
    return `${key.tenantId}\0${key.toolId}\0${key.version}\0${key.configDigest}\0${key.blobDigest}`;
  }

  private counter(toolId: string): ReferenceCounter {
    let value = this.counters.get(toolId);
    if (!value) {
      value = { hits: 0, misses: 0, evictions: 0 };
      this.counters.set(toolId, value);
    }
    return value;
  }

  get(key: ToolResultKey): Uint8Array | undefined {
    const id = this.keyId(key);
    const index = this.entries.findIndex((entry) => entry.id === id);
    if (index === -1) {
      this.counter(key.toolId).misses += 1;
      return undefined;
    }
    const [entry] = this.entries.splice(index, 1);
    if (!entry) throw new Error('Reference model lookup error');
    this.entries.push(entry);
    this.counter(key.toolId).hits += 1;
    return Uint8Array.from(entry.output);
  }

  put(key: ToolResultKey, output: Uint8Array): boolean {
    if (output.byteLength === 0 || output.byteLength > this.byteBudget) {
      return false;
    }
    const id = this.keyId(key);
    const copy = Uint8Array.from(output);
    const existingIndex = this.entries.findIndex((entry) => entry.id === id);
    if (existingIndex !== -1) {
      const [removed] = this.entries.splice(existingIndex, 1);
      if (removed) this.bytesUsed -= removed.output.byteLength;
    }
    while (this.bytesUsed + copy.byteLength > this.byteBudget) {
      const oldest = this.entries.shift();
      if (!oldest) throw new Error('Reference model accounting error');
      this.bytesUsed -= oldest.output.byteLength;
      this.counter(oldest.toolId).evictions += 1;
    }
    this.entries.push({ id, toolId: key.toolId, output: copy });
    this.bytesUsed += copy.byteLength;
    return true;
  }

  report(toolIds: readonly string[]): ToolCacheReport {
    return {
      tools: toolIds.map((toolId) => {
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
      retainedOutputBytes: this.bytesUsed,
      byteBudget: this.byteBudget,
    };
  }

  survivorIds(): readonly string[] {
    return this.entries.map((entry) => entry.id);
  }
}

function makeKey(
  tenant: Tenant,
  tool: (typeof ACTIVE_TOOLS)[number],
  version: Version,
  config: (typeof CONFIGS)[number],
  blob: (typeof BLOBS)[number],
): ToolResultKey {
  return {
    tenantId: tenant,
    toolId: tool,
    version,
    configDigest: config,
    blobDigest: blob,
  };
}

function bytes(size: number, tag: number): Uint8Array {
  return new Uint8Array(size).fill(tag);
}

function formatOp(step: number, op: Operation): string {
  const key = `${op.key.tenantId}/${op.key.toolId}@${op.key.version}:${op.key.configDigest[0]}:${op.key.blobDigest[0]}`;
  if (op.kind === 'get') return `#${step} get ${key}`;
  const tag = op.output.byteLength > 0 ? op.output[0] : '-';
  return `#${step} put ${key} len=${op.output.byteLength} tag=${tag}`;
}

function failureContext(label: string, budget: number, trace: readonly string[]): string {
  const tail = trace.slice(-12).join('\n  ');
  return `${label} (budget=${budget})\nRecent trace:\n  ${tail}`;
}

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

const KEY_POOL: readonly ToolResultKey[] = [
  makeKey('tenant-alpha', 'lint', '1.0.0', CONFIGS[0], BLOBS[0]),
  makeKey('tenant-alpha', 'lint', '1.1.0', CONFIGS[0], BLOBS[0]),
  makeKey('tenant-alpha', 'lint', '1.0.0', CONFIGS[1], BLOBS[0]),
  makeKey('tenant-beta', 'lint', '1.0.0', CONFIGS[0], BLOBS[0]),
  makeKey('tenant-beta', 'scan', '1.0.0', CONFIGS[0], BLOBS[1]),
  makeKey('tenant-beta', 'scan', '1.1.0', CONFIGS[1], BLOBS[1]),
  makeKey('tenant-gamma', 'audit', '1.0.0', CONFIGS[0], BLOBS[2]),
  makeKey('tenant-gamma', 'audit', '1.1.0', CONFIGS[1], BLOBS[0]),
];

function runTrace(
  label: string,
  budget: number,
  operations: readonly Operation[],
): { store: MemoryToolResultStore; ref: ReferenceCacheModel } {
  const store = new MemoryToolResultStore(budget);
  const ref = new ReferenceCacheModel(budget);
  const trace: string[] = [];

  for (let i = 0; i < operations.length; i += 1) {
    const op = operations[i]!;
    trace.push(formatOp(i, op));
    const ctx = () => failureContext(label, budget, trace);

    if (op.kind === 'get') {
      const actual = store.get(op.key);
      const expected = ref.get(op.key);
      expect(actual, ctx()).toEqual(expected);
      if (actual && actual.byteLength > 0) {
        // Mutating the returned copy must not affect retained bytes.
        actual[0] = (actual[0]! + 1) & 0xff;
      }
    } else {
      const actual = store.put(op.key, op.output);
      const expected = ref.put(op.key, op.output);
      expect(actual, ctx()).toBe(expected);
    }

    expect(store.bytesUsed, ctx()).toBe(ref.bytesUsed);
    expect(store.bytesUsed, ctx()).toBeLessThanOrEqual(store.byteBudget);
    const actualReport = createToolCacheReport(store, REPORT_TOOLS);
    expect(actualReport, ctx()).toEqual(ref.report(REPORT_TOOLS));
    expect(actualReport.tools.find((row) => row.toolId === IDLE_TOOL)?.hitRate, ctx()).toBeNull();
  }

  // Final reads over the full pool prove the exact surviving keys and byte values.
  for (let j = 0; j < KEY_POOL.length; j += 1) {
    const key = KEY_POOL[j]!;
    trace.push(formatOp(operations.length + j, { kind: 'get', key }));
    const ctx = () => failureContext(`${label}/verify`, budget, trace);
    expect(store.get(key), ctx()).toEqual(ref.get(key));
    expect(store.bytesUsed, ctx()).toBe(ref.bytesUsed);
    expect(createToolCacheReport(store, REPORT_TOOLS), ctx()).toEqual(ref.report(REPORT_TOOLS));
  }

  const finalReport = createToolCacheReport(store, REPORT_TOOLS);
  const idleRow = finalReport.tools.find((row) => row.toolId === IDLE_TOOL);
  expect(idleRow, failureContext(`${label}/idle`, budget, trace)).toEqual({
    toolId: IDLE_TOOL,
    hits: 0,
    misses: 0,
    evictions: 0,
    hitRate: null,
  });

  return { store, ref };
}

function generateOperations(seed: number, budget: number, count: number): Operation[] {
  const rng = createRng(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(rng() * items.length)]!;
  const ops: Operation[] = [];

  for (let i = 0; i < count; i += 1) {
    const key = pick(KEY_POOL);
    if (rng() < 0.42) {
      ops.push({ kind: 'get', key });
    } else {
      // Bias sizes to hit zero, within budget, exact capacity, and oversized refusals.
      const sizeRoll = rng();
      let size: number;
      if (sizeRoll < 0.08) {
        size = 0;
      } else if (sizeRoll < 0.25) {
        size = budget + 1 + Math.floor(rng() * 3);
      } else if (sizeRoll < 0.4 && budget > 0) {
        size = budget;
      } else {
        size = 1 + Math.floor(rng() * Math.max(1, budget));
      }
      const tag = 10 + (i % 200);
      ops.push({ kind: 'put', key, output: bytes(size, tag) });
    }
  }
  return ops;
}

describe('cache eviction trace against reference model', () => {
  it('matches the reference model for a zero byte budget', () => {
    const ops: Operation[] = [
      { kind: 'put', key: KEY_POOL[0]!, output: bytes(1, 11) },
      { kind: 'put', key: KEY_POOL[1]!, output: bytes(0, 12) },
      { kind: 'get', key: KEY_POOL[0]! },
      { kind: 'put', key: KEY_POOL[4]!, output: bytes(4, 13) },
      { kind: 'get', key: KEY_POOL[4]! },
      { kind: 'get', key: KEY_POOL[6]! },
    ];
    const { store, ref } = runTrace('zero-budget', 0, ops);
    expect(store.bytesUsed).toBe(0);
    expect(ref.survivorIds()).toEqual([]);
  });

  it('matches the reference model at exact capacity with recency refresh, replacement, and refusal', () => {
    const [kAlphaLint, kAlphaLintV2, kAlphaLintCfg2, kBetaLint, kBetaScan, , kGammaAudit] =
      KEY_POOL;
    const ops: Operation[] = [
      // Exact capacity fill across two tenants and tools (2 + 2 = 4).
      { kind: 'put', key: kAlphaLint!, output: bytes(2, 10) },
      { kind: 'put', key: kBetaScan!, output: bytes(2, 20) },
      // Hit refreshes kAlphaLint so kBetaScan becomes the eviction victim.
      { kind: 'get', key: kAlphaLint! },
      // Different version and config dimensions miss independently.
      { kind: 'get', key: kAlphaLintV2! },
      { kind: 'get', key: kAlphaLintCfg2! },
      // Exact capacity replacement with larger value evicts kBetaScan, not kAlphaLint.
      { kind: 'put', key: kAlphaLint!, output: bytes(3, 11) },
      // Refused oversized write and empty write do not evict or change counters.
      { kind: 'put', key: kGammaAudit!, output: bytes(5, 30) },
      { kind: 'put', key: kGammaAudit!, output: bytes(0, 31) },
      // Smaller replacement frees space for kBetaLint to fit at exact capacity (1 + 3 = 4).
      { kind: 'put', key: kAlphaLint!, output: bytes(1, 12) },
      { kind: 'put', key: kBetaLint!, output: bytes(3, 40) },
      // Exact single-entry capacity write evicts both prior survivors.
      { kind: 'put', key: kGammaAudit!, output: bytes(4, 50) },
      { kind: 'get', key: kGammaAudit! },
    ];
    const { store, ref } = runTrace('exact-capacity', 4, ops);
    expect(store.bytesUsed).toBe(4);
    expect(ref.survivorIds()).toHaveLength(1);
  });

  it.each([
    { seed: 101, budget: 3, steps: 60 },
    { seed: 202, budget: 5, steps: 80 },
    { seed: 303, budget: 8, steps: 80 },
  ])(
    'matches the reference model for deterministic trace seed=$seed budget=$budget',
    ({ seed, budget, steps }) => {
      const ops = generateOperations(seed, budget, steps);
      runTrace(`seed-${seed}`, budget, ops);
    },
  );
});
