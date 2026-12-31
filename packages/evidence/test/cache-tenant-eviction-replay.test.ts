import { describe, expect, it } from 'vitest';
import { createToolCacheReport, type ToolCacheReport } from '../src/tool-cache-report.js';
import {
  MemoryToolResultStore,
  getOrExecuteToolResult,
  type ToolResultKey,
  type ToolResultMetrics,
} from '../src/tool-result-cache.js';

const TOOL_ID = 'tenant-replay-tool';
const VERSION = '1.0.0';
const CONFIG_DIGEST = 'c'.repeat(64);
const BLOB_DIGEST = 'b'.repeat(64);
const BYTE_BUDGET = 12;

const TENANTS = ['tenant-alpha', 'tenant-beta', 'tenant-gamma'] as const;
type TenantId = (typeof TENANTS)[number];

const encoder = new TextEncoder();
const encodeBytes = (text: string): Uint8Array => encoder.encode(text);

function sharedKey(tenantId: TenantId): ToolResultKey {
  return {
    tenantId,
    toolId: TOOL_ID,
    version: VERSION,
    configDigest: CONFIG_DIGEST,
    blobDigest: BLOB_DIGEST,
  };
}

interface ModelEntry {
  readonly tenantId: TenantId;
  readonly output: Uint8Array;
}

/**
 * Independent LRU model backed by a plain array (oldest at index 0, most
 * recently used at the end). Assumes all keys share TOOL_ID, VERSION,
 * CONFIG_DIGEST and BLOB_DIGEST so only tenantId distinguishes entries.
 */
class ReferenceTenantLruModel {
  private readonly entries: ModelEntry[] = [];
  hits = 0;
  misses = 0;
  evictions = 0;
  executions = 0;
  bytesUsed = 0;

  constructor(readonly byteBudget: number) {}

  execute(tenantId: TenantId, candidateOutput: Uint8Array): Uint8Array {
    const index = this.entries.findIndex((entry) => entry.tenantId === tenantId);
    if (index !== -1) {
      this.hits += 1;
      const [existing] = this.entries.splice(index, 1);
      if (!existing) throw new Error('Reference model lookup error');
      this.entries.push(existing);
      return Uint8Array.from(existing.output);
    }

    this.misses += 1;
    this.executions += 1;
    this.storeIfAllowed(tenantId, candidateOutput);
    return Uint8Array.from(candidateOutput);
  }

  put(tenantId: TenantId, output: Uint8Array): boolean {
    return this.storeIfAllowed(tenantId, output);
  }

  private storeIfAllowed(tenantId: TenantId, output: Uint8Array): boolean {
    if (output.byteLength === 0 || output.byteLength > this.byteBudget) {
      return false;
    }
    const copy = Uint8Array.from(output);
    const existingIndex = this.entries.findIndex((entry) => entry.tenantId === tenantId);
    if (existingIndex !== -1) {
      const [removed] = this.entries.splice(existingIndex, 1);
      if (removed) this.bytesUsed -= removed.output.byteLength;
    }
    while (this.bytesUsed + copy.byteLength > this.byteBudget) {
      const oldest = this.entries.shift();
      if (!oldest) throw new Error('Reference model accounting error');
      this.bytesUsed -= oldest.output.byteLength;
      this.evictions += 1;
    }
    this.entries.push({ tenantId, output: copy });
    this.bytesUsed += copy.byteLength;
    return true;
  }

  metrics(): ToolResultMetrics {
    return {
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
    };
  }

  report(): ToolCacheReport {
    const lookups = this.hits + this.misses;
    return {
      tools: [
        {
          toolId: TOOL_ID,
          hits: this.hits,
          misses: this.misses,
          evictions: this.evictions,
          hitRate: lookups === 0 ? null : this.hits / lookups,
        },
      ],
      retainedOutputBytes: this.bytesUsed,
      byteBudget: this.byteBudget,
    };
  }

  order(): readonly TenantId[] {
    return this.entries.map((entry) => entry.tenantId);
  }
}

function assertReportHasNoIdentifiers(
  report: ToolCacheReport,
  sensitiveValues: readonly string[],
): void {
  expect(Object.keys(report)).toEqual(['tools', 'retainedOutputBytes', 'byteBudget']);
  for (const row of report.tools) {
    expect(Object.keys(row)).toEqual(['toolId', 'hits', 'misses', 'evictions', 'hitRate']);
  }
  const serialized = JSON.stringify(report);
  for (const value of sensitiveValues) {
    expect(serialized).not.toContain(value);
  }
}

describe('tool cache tenant separation under eviction replay', () => {
  it('matches an independent LRU model across interleaved tenants, refresh, replacement and oversized writes', async () => {
    const store = new MemoryToolResultStore(BYTE_BUDGET);
    const model = new ReferenceTenantLruModel(BYTE_BUDGET);
    let executionCount = 0;

    const syntheticOutputs = [
      'A1---',
      'B1---',
      'A-NEW',
      'G1---',
      'A-HIT',
      'B2---',
      'A3S',
      'A8-LARGE',
      'G13-OVERSIZED',
      'B13-OVERSIZED',
      'A-NO!',
      'B4!!',
    ];
    const sensitiveValues = [...TENANTS, CONFIG_DIGEST, BLOB_DIGEST, ...syntheticOutputs];

    const assertState = (label: string) => {
      expect(executionCount, `${label}: executions`).toBe(model.executions);
      expect(store.bytesUsed, `${label}: bytesUsed`).toBe(model.bytesUsed);
      expect(store.bytesUsed, `${label}: within budget`).toBeLessThanOrEqual(store.byteBudget);
      expect(store.metrics(TOOL_ID), `${label}: metrics`).toEqual(model.metrics());

      const report = createToolCacheReport(store, [TOOL_ID]);
      expect(report, `${label}: report`).toEqual(model.report());
      expect(Object.isFrozen(report), `${label}: frozen report`).toBe(true);
      expect(Object.isFrozen(report.tools), `${label}: frozen tools`).toBe(true);
      expect(Object.isFrozen(report.tools[0]), `${label}: frozen tool entry`).toBe(true);
      assertReportHasNoIdentifiers(report, sensitiveValues);
    };

    const runExecute = async (label: string, tenantId: TenantId, payload: string) => {
      const candidate = encodeBytes(payload);
      const expectedBytes = model.execute(tenantId, candidate);
      const actual = await getOrExecuteToolResult(store, sharedKey(tenantId), async () => {
        executionCount += 1;
        return { status: 'succeeded', output: encodeBytes(payload) };
      });
      expect(actual.status, `${label}: status`).toBe('succeeded');
      if (actual.status === 'succeeded') {
        expect(actual.output, `${label}: bytes`).toEqual(expectedBytes);
      }
      assertState(label);
    };

    const runPut = (label: string, tenantId: TenantId, payload: string) => {
      const value = encodeBytes(payload);
      const expectedStored = model.put(tenantId, value);
      expect(store.put(sharedKey(tenantId), value), `${label}: put`).toBe(expectedStored);
      assertState(label);
    };

    // 1. Alpha misses and occupies 5 bytes: [alpha(5)]
    await runExecute('step 1 alpha miss', 'tenant-alpha', 'A1---');
    expect(model.order()).toEqual(['tenant-alpha']);

    // 2. Beta misses with identical tool/version/config/blob and occupies 5 bytes: [alpha(5), beta(5)]
    await runExecute('step 2 beta miss', 'tenant-beta', 'B1---');
    expect(model.order()).toEqual(['tenant-alpha', 'tenant-beta']);

    // 3. Alpha hits and refreshes recency ahead of beta: [beta(5), alpha(5)]
    await runExecute('step 3 alpha refresh hit', 'tenant-alpha', 'A-NEW');
    expect(model.order()).toEqual(['tenant-beta', 'tenant-alpha']);

    // 4. Gamma misses (5 bytes) and evicts oldest entry (beta), not alpha: [alpha(5), gamma(5)]
    await runExecute('step 4 gamma evicts beta', 'tenant-gamma', 'G1---');
    expect(model.order()).toEqual(['tenant-alpha', 'tenant-gamma']);

    // 5. Alpha still hits with its original bytes: [gamma(5), alpha(5)]
    await runExecute('step 5 alpha retained hit', 'tenant-alpha', 'A-HIT');
    expect(model.order()).toEqual(['tenant-gamma', 'tenant-alpha']);

    // 6. Beta misses after eviction and evicts oldest entry (gamma): [alpha(5), beta(5)]
    await runExecute('step 6 beta re-executes and evicts gamma', 'tenant-beta', 'B2---');
    expect(model.order()).toEqual(['tenant-alpha', 'tenant-beta']);

    // 7. Smaller replacement for alpha frees bytes without counting as eviction: [beta(5), alpha(3)]
    runPut('step 7 alpha smaller replacement', 'tenant-alpha', 'A3S');
    expect(model.order()).toEqual(['tenant-beta', 'tenant-alpha']);
    expect(store.metrics(TOOL_ID).evictions).toBe(2);

    // 8. Larger replacement for alpha evicts oldest entry (beta): [alpha(8)]
    runPut('step 8 alpha larger replacement evicts beta', 'tenant-alpha', 'A8-LARGE');
    expect(model.order()).toEqual(['tenant-alpha']);
    expect(store.metrics(TOOL_ID).evictions).toBe(3);

    // 9. Oversized direct put for gamma is refused without evicting alpha: [alpha(8)]
    runPut('step 9 gamma oversized put refused', 'tenant-gamma', 'G13-OVERSIZED');
    expect(model.order()).toEqual(['tenant-alpha']);

    // 10. Oversized execution for beta runs, returns its bytes, and is not cached: [alpha(8)]
    await runExecute('step 10 beta oversized execute refused', 'tenant-beta', 'B13-OVERSIZED');
    expect(model.order()).toEqual(['tenant-alpha']);

    // 11. Alpha still hits with the 8-byte replacement value: [alpha(8)]
    await runExecute('step 11 alpha hit after oversized writes', 'tenant-alpha', 'A-NO!');
    expect(model.order()).toEqual(['tenant-alpha']);

    // 12. Beta misses again (oversized output was never retained) and fits exactly: [alpha(8), beta(4)]
    await runExecute('step 12 beta misses and fills exact budget', 'tenant-beta', 'B4!!');
    expect(model.order()).toEqual(['tenant-alpha', 'tenant-beta']);
    expect(store.bytesUsed).toBe(BYTE_BUDGET);
  });

  it('keeps tenants isolated when concurrent misses share identical tool, version, config and blob digests', async () => {
    const store = new MemoryToolResultStore(BYTE_BUDGET);
    const alphaOutput = encodeBytes('ALPHA6');
    const betaOutput = encodeBytes('BETA-6');
    let executions = 0;

    const [alphaResult, betaResult] = await Promise.all([
      getOrExecuteToolResult(store, sharedKey('tenant-alpha'), async () => {
        executions += 1;
        return { status: 'succeeded', output: alphaOutput };
      }),
      getOrExecuteToolResult(store, sharedKey('tenant-beta'), async () => {
        executions += 1;
        return { status: 'succeeded', output: betaOutput };
      }),
    ]);

    expect(executions).toBe(2);
    expect(alphaResult).toEqual({ status: 'succeeded', output: alphaOutput });
    expect(betaResult).toEqual({ status: 'succeeded', output: betaOutput });
    expect(store.bytesUsed).toBe(alphaOutput.byteLength + betaOutput.byteLength);
    expect(store.bytesUsed).toBeLessThanOrEqual(store.byteBudget);

    const alphaCached = await getOrExecuteToolResult(store, sharedKey('tenant-alpha'), async () => {
      executions += 1;
      return { status: 'succeeded', output: encodeBytes('WRONG!') };
    });
    const betaCached = await getOrExecuteToolResult(store, sharedKey('tenant-beta'), async () => {
      executions += 1;
      return { status: 'succeeded', output: encodeBytes('WRONG!') };
    });

    expect(executions).toBe(2);
    expect(alphaCached).toEqual({ status: 'succeeded', output: alphaOutput });
    expect(betaCached).toEqual({ status: 'succeeded', output: betaOutput });

    const report = createToolCacheReport(store, [TOOL_ID]);
    assertReportHasNoIdentifiers(report, [
      'tenant-alpha',
      'tenant-beta',
      CONFIG_DIGEST,
      BLOB_DIGEST,
      'ALPHA6',
      'BETA-6',
    ]);
    expect(report).toEqual({
      tools: [
        {
          toolId: TOOL_ID,
          hits: 2,
          misses: 2,
          evictions: 0,
          hitRate: 0.5,
        },
      ],
      retainedOutputBytes: BYTE_BUDGET,
      byteBudget: BYTE_BUDGET,
    });
  });
});
