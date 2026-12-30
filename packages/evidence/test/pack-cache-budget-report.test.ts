import { describe, expect, it, vi } from 'vitest';
import { createCachedToolPackExecutor } from '../src/cached-pack-executor.js';
import { createToolCacheReport, type ToolCacheReport } from '../src/tool-cache-report.js';
import { runToolPackReport, type ToolPackRequest } from '../src/tool-pack-runner.js';
import { MemoryToolResultStore } from '../src/tool-result-cache.js';

const encoder = new TextEncoder();

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const REVIEW_RUN_ID = '22222222-2222-4222-8222-222222222222';
const ARTIFACT_ID = '33333333-3333-4333-8333-333333333333';
const SNAPSHOT_ID = '44444444-4444-4444-8444-444444444444';
const HEAD_SHA = 'a'.repeat(40);
const CONFIG_DIGEST_ALPHA = '1'.repeat(64);
const CONFIG_DIGEST_BETA = '2'.repeat(64);
const BLOB_DIGEST_1 = 'b'.repeat(64);
const BLOB_DIGEST_2 = 'c'.repeat(64);
const BLOB_DIGEST_OVERSIZED = 'd'.repeat(64);
const CONFIG_REF_ALPHA = 'cfg-alpha-v1';
const CONFIG_REF_BETA = 'cfg-beta-v1';

const CATALOG = ['alpha', 'beta', 'unused'] as const;
const BYTE_BUDGET = 80;
const ENTRY_BYTES = 40;
const OVERSIZED_BYTES = 81;

const pack = {
  schemaVersion: 1 as const,
  tools: {
    alpha: { version: '1.0.0', normalizer: 'lcov' as const },
    beta: { version: '1.0.0', normalizer: 'lcov' as const },
    unused: { version: '1.0.0', normalizer: 'lcov' as const },
  },
};

function syntheticLcov(label: string, targetBytes: number): Uint8Array {
  const prefix = `SF:${label}.ts\nDA:1,1\n`;
  const suffix = 'end_of_record\n';
  const paddingLength = targetBytes - encoder.encode(prefix + suffix).byteLength;
  if (paddingLength < 0) throw new RangeError(`Report target ${targetBytes} is too small`);
  const bytes = encoder.encode(prefix + '0'.repeat(paddingLength) + suffix);
  expect(bytes.byteLength).toBe(targetBytes);
  return bytes;
}

function makeRequest(toolId: 'alpha' | 'beta', contentHash: string): ToolPackRequest {
  return {
    pack,
    toolId,
    version: '1.0.0',
    configurationRef: toolId === 'alpha' ? CONFIG_REF_ALPHA : CONFIG_REF_BETA,
    snapshot: {
      tenantId: TENANT_ID,
      reviewRunId: REVIEW_RUN_ID,
      headSha: HEAD_SHA,
      snapshotId: SNAPSHOT_ID,
      contentHash,
    },
    binding: {
      tenantId: TENANT_ID,
      reviewRunId: REVIEW_RUN_ID,
      artifactId: ARTIFACT_ID,
      headSha: HEAD_SHA,
    },
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles: [{ path: 'alpha.ts', lines: [{ start: 1, end: 1 }] }],
  };
}

function expectedHitRate(hits: number, misses: number): number | null {
  const lookups = hits + misses;
  return lookups === 0 ? null : hits / lookups;
}

function assertSnapshotShapeAndIsolation(snapshot: ToolCacheReport) {
  expect(Object.isFrozen(snapshot)).toBe(true);
  expect(Object.isFrozen(snapshot.tools)).toBe(true);
  for (const row of snapshot.tools) expect(Object.isFrozen(row)).toBe(true);
  expect(snapshot.retainedOutputBytes).toBeLessThanOrEqual(snapshot.byteBudget);

  const serialized = JSON.stringify(snapshot);
  for (const forbidden of [
    TENANT_ID,
    REVIEW_RUN_ID,
    ARTIFACT_ID,
    SNAPSHOT_ID,
    HEAD_SHA,
    CONFIG_REF_ALPHA,
    CONFIG_REF_BETA,
    CONFIG_DIGEST_ALPHA,
    CONFIG_DIGEST_BETA,
    BLOB_DIGEST_1,
    BLOB_DIGEST_2,
    BLOB_DIGEST_OVERSIZED,
    'SF:',
    'end_of_record',
  ]) {
    expect(serialized).not.toContain(forbidden);
  }
}

describe('pack cache budget reporting through runner traffic', () => {
  it('tracks per-tool hit rates, LRU eviction attribution, re-execution, and refused oversized writes', async () => {
    const store = new MemoryToolResultStore(BYTE_BUDGET);
    const reports = new Map<string, Uint8Array>([
      [`alpha:${BLOB_DIGEST_1}`, syntheticLcov('alpha-one', ENTRY_BYTES)],
      [`alpha:${BLOB_DIGEST_2}`, syntheticLcov('alpha-two', ENTRY_BYTES)],
      [`alpha:${BLOB_DIGEST_OVERSIZED}`, syntheticLcov('alpha-big', OVERSIZED_BYTES)],
      [`beta:${BLOB_DIGEST_1}`, syntheticLcov('beta-one', ENTRY_BYTES)],
    ]);

    const executions: string[] = [];
    const ingested: Array<{ toolId: string; byteLength: number }> = [];

    const execute = createCachedToolPackExecutor({
      store,
      resolveDigests: (input) => ({
        configDigest: input.toolId === 'alpha' ? CONFIG_DIGEST_ALPHA : CONFIG_DIGEST_BETA,
        blobDigest: input.snapshot.contentHash,
      }),
      execute: async (input) => {
        const key = `${input.toolId}:${input.snapshot.contentHash}`;
        const report = reports.get(key);
        if (!report) return { status: 'failed' };
        executions.push(key);
        return { status: 'succeeded', report };
      },
    });

    const ingest = vi.fn(async (input) => {
      const byteLength = input.report?.bytes.byteLength ?? input.sarif.byteLength;
      ingested.push({ toolId: input.toolPack.toolId, byteLength });
      return { recorded: true, byteLength } as never;
    });

    const history: Array<{ snapshot: ToolCacheReport; copy: ToolCacheReport }> = [];
    const captureAndCheck = (
      expected: readonly [
        alpha: { hits: number; misses: number; evictions: number },
        beta: { hits: number; misses: number; evictions: number },
      ],
      retainedOutputBytes: number,
    ) => {
      const snapshot = createToolCacheReport(store, CATALOG);
      assertSnapshotShapeAndIsolation(snapshot);
      expect(snapshot).toEqual({
        tools: [
          {
            toolId: 'alpha',
            ...expected[0],
            hitRate: expectedHitRate(expected[0].hits, expected[0].misses),
          },
          {
            toolId: 'beta',
            ...expected[1],
            hitRate: expectedHitRate(expected[1].hits, expected[1].misses),
          },
          {
            toolId: 'unused',
            hits: 0,
            misses: 0,
            evictions: 0,
            hitRate: null,
          },
        ],
        retainedOutputBytes,
        byteBudget: BYTE_BUDGET,
      });
      history.push({ snapshot, copy: structuredClone(snapshot) });
    };

    // 1. Alpha miss fills half the byte budget.
    await runToolPackReport(makeRequest('alpha', BLOB_DIGEST_1), { execute, ingest });
    captureAndCheck(
      [
        { hits: 0, misses: 1, evictions: 0 },
        { hits: 0, misses: 0, evictions: 0 },
      ],
      ENTRY_BYTES,
    );

    // 2. Beta miss fills the remaining byte budget.
    await runToolPackReport(makeRequest('beta', BLOB_DIGEST_1), { execute, ingest });
    captureAndCheck(
      [
        { hits: 0, misses: 1, evictions: 0 },
        { hits: 0, misses: 1, evictions: 0 },
      ],
      BYTE_BUDGET,
    );

    // 3. Intervening alpha hit refreshes alpha recency and skips execution while still ingesting.
    await runToolPackReport(makeRequest('alpha', BLOB_DIGEST_1), { execute, ingest });
    captureAndCheck(
      [
        { hits: 1, misses: 1, evictions: 0 },
        { hits: 0, misses: 1, evictions: 0 },
      ],
      BYTE_BUDGET,
    );

    // 4. New alpha miss evicts least-recently-used beta.
    await runToolPackReport(makeRequest('alpha', BLOB_DIGEST_2), { execute, ingest });
    captureAndCheck(
      [
        { hits: 1, misses: 2, evictions: 0 },
        { hits: 0, misses: 1, evictions: 1 },
      ],
      BYTE_BUDGET,
    );

    // 5. Evicted beta re-executes and evicts least-recently-used alpha entry.
    await runToolPackReport(makeRequest('beta', BLOB_DIGEST_1), { execute, ingest });
    captureAndCheck(
      [
        { hits: 1, misses: 2, evictions: 1 },
        { hits: 0, misses: 2, evictions: 1 },
      ],
      BYTE_BUDGET,
    );

    // 6. Oversized alpha output is ingested but refused by the cache without evicting existing entries.
    await runToolPackReport(makeRequest('alpha', BLOB_DIGEST_OVERSIZED), { execute, ingest });
    captureAndCheck(
      [
        { hits: 1, misses: 3, evictions: 1 },
        { hits: 0, misses: 2, evictions: 1 },
      ],
      BYTE_BUDGET,
    );

    // 7. Beta hit confirms the oversized write did not evict retained entries.
    await runToolPackReport(makeRequest('beta', BLOB_DIGEST_1), { execute, ingest });
    captureAndCheck(
      [
        { hits: 1, misses: 3, evictions: 1 },
        { hits: 1, misses: 2, evictions: 1 },
      ],
      BYTE_BUDGET,
    );

    // Confirm runner executed only misses and ingested every run.
    expect(executions).toEqual([
      `alpha:${BLOB_DIGEST_1}`,
      `beta:${BLOB_DIGEST_1}`,
      `alpha:${BLOB_DIGEST_2}`,
      `beta:${BLOB_DIGEST_1}`,
      `alpha:${BLOB_DIGEST_OVERSIZED}`,
    ]);
    expect(ingested).toEqual([
      { toolId: 'alpha', byteLength: ENTRY_BYTES },
      { toolId: 'beta', byteLength: ENTRY_BYTES },
      { toolId: 'alpha', byteLength: ENTRY_BYTES },
      { toolId: 'alpha', byteLength: ENTRY_BYTES },
      { toolId: 'beta', byteLength: ENTRY_BYTES },
      { toolId: 'alpha', byteLength: OVERSIZED_BYTES },
      { toolId: 'beta', byteLength: ENTRY_BYTES },
    ]);

    // Confirm earlier point-in-time snapshots remain unchanged after later traffic.
    for (const { snapshot, copy } of history) {
      expect(snapshot).toEqual(copy);
    }
  });
});
