import { describe, expect, it } from 'vitest';
import { createCachedToolPackExecutor } from '../src/cached-pack-executor.js';
import {
  deliverToolCacheReport,
  type ToolCacheReportSink,
} from '../src/tool-cache-report-delivery.js';
import { runToolPackReport, type ToolPackRequest } from '../src/tool-pack-runner.js';
import { MemoryToolResultStore } from '../src/tool-result-cache.js';

const tenantId = '11111111-1111-4111-8111-111111111111';
const reviewRunId = '22222222-2222-4222-8222-222222222222';
const artifactId = '33333333-3333-4333-8333-333333333333';
const snapshotId = '44444444-4444-4444-8444-444444444444';
const headSha = 'a'.repeat(40);
const blobA = 'b'.repeat(64);
const blobB = 'c'.repeat(64);
const configAlpha = '1'.repeat(64);
const configBeta = '2'.repeat(64);
const budget = 64;
const entryBytes = 32;
const encoder = new TextEncoder();

const pack = {
  schemaVersion: 1 as const,
  tools: {
    alpha: { version: '1.0.0', normalizer: 'lcov' as const },
    beta: { version: '1.0.0', normalizer: 'lcov' as const },
    unused: { version: '1.0.0', normalizer: 'lcov' as const },
  },
};

function reportBytes(name: string): Uint8Array {
  const prefix = `SF:${name}.ts\nDA:1,1\n`;
  const suffix = 'end_of_record\n';
  return encoder.encode(
    prefix + 'x'.repeat(entryBytes - encoder.encode(prefix + suffix).length) + suffix,
  );
}

function request(toolId: 'alpha' | 'beta', contentHash: string): ToolPackRequest {
  return {
    pack,
    toolId,
    version: '1.0.0',
    configurationRef: `cfg-${toolId}-private`,
    snapshot: { tenantId, reviewRunId, headSha, snapshotId, contentHash },
    binding: { tenantId, reviewRunId, artifactId, headSha },
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles: [{ path: 'src/input.ts', lines: [{ start: 1, end: 1 }] }],
  };
}

interface PendingDelivery {
  readonly report: unknown;
  readonly resolve: () => void;
  readonly reject: (reason?: unknown) => void;
}

function recordingSink() {
  const calls: PendingDelivery[] = [];
  const sink: ToolCacheReportSink = (report) =>
    new Promise<void>((resolve, reject) => calls.push({ report, resolve, reject }));
  return { calls, sink };
}

describe('cached pack report export cycle', () => {
  it('delivers cumulative snapshots across runner cache activity and a rejected acknowledgement', async () => {
    const store = new MemoryToolResultStore(budget);
    const executions: string[] = [];
    const ingestions: string[] = [];
    const execute = createCachedToolPackExecutor({
      store,
      resolveDigests: (input) => ({
        configDigest: input.toolId === 'alpha' ? configAlpha : configBeta,
        blobDigest: input.snapshot.contentHash,
      }),
      execute: async (input) => {
        executions.push(`${input.toolId}:${input.snapshot.contentHash}`);
        return {
          status: 'succeeded',
          report: reportBytes(input.snapshot.contentHash === blobA ? 'a' : 'b'),
        };
      },
    });
    const run = (toolId: 'alpha' | 'beta', blob: string) =>
      runToolPackReport(request(toolId, blob), {
        execute,
        ingest: async (input) => {
          ingestions.push(input.provenance.toolName);
          return { recorded: true } as never;
        },
      });
    const { calls, sink } = recordingSink();
    const deliver = () => deliverToolCacheReport(store, ['alpha', 'beta', 'unused'], sink);
    const expectBound = () => expect(store.bytesUsed).toBeLessThanOrEqual(budget);

    await run('alpha', blobA);
    await run('beta', blobA);
    expect(store.bytesUsed).toBe(budget);

    const firstDelivery = deliver();
    expect(calls).toHaveLength(1);
    const firstSnapshot = {
      tools: [
        { toolId: 'alpha', hits: 0, misses: 1, evictions: 0, hitRate: 0 },
        { toolId: 'beta', hits: 0, misses: 1, evictions: 0, hitRate: 0 },
        { toolId: 'unused', hits: 0, misses: 0, evictions: 0, hitRate: null },
      ],
      retainedOutputBytes: budget,
      byteBudget: budget,
    };
    expect(calls[0]!.report).toEqual(firstSnapshot);

    // Hit alpha to make beta oldest, then a new alpha miss evicts beta.
    await run('alpha', blobA);
    await run('alpha', blobB);
    expectBound();
    expect(store.bytesUsed).toBe(budget);
    expect(calls[0]!.report).toEqual(firstSnapshot);
    const ingestionCountBeforeRejection = ingestions.length;
    const bytesBeforeRejection = store.bytesUsed;
    calls[0]!.reject(new Error('private sink diagnostic'));
    const rejected = await firstDelivery;
    expect(rejected).toEqual({ status: 'failed', reason: 'sink_rejected', report: firstSnapshot });
    expect(JSON.stringify(rejected)).not.toContain('private sink diagnostic');
    expect(ingestions).toHaveLength(ingestionCountBeforeRejection);
    expect(store.bytesUsed).toBe(bytesBeforeRejection);

    // Beta was evicted, so this runner invocation must execute it again.
    await run('beta', blobA);
    expect(ingestions).toEqual(['alpha', 'beta', 'alpha', 'alpha', 'beta']);
    expect(executions).toEqual([
      `alpha:${blobA}`,
      `beta:${blobA}`,
      `alpha:${blobB}`,
      `beta:${blobA}`,
    ]);
    expect(store.metrics('alpha')).toEqual({ hits: 1, misses: 2, evictions: 1 });
    expect(store.metrics('beta')).toEqual({ hits: 0, misses: 2, evictions: 1 });
    expectBound();
    const bytesAfterFailure = store.bytesUsed;

    const secondDelivery = deliver();
    expect(calls).toHaveLength(2);
    const secondSnapshot = {
      tools: [
        { toolId: 'alpha', hits: 1, misses: 2, evictions: 1, hitRate: 1 / 3 },
        { toolId: 'beta', hits: 0, misses: 2, evictions: 1, hitRate: 0 },
        { toolId: 'unused', hits: 0, misses: 0, evictions: 0, hitRate: null },
      ],
      retainedOutputBytes: budget,
      byteBudget: budget,
    };
    expect(calls[1]!.report).toEqual(secondSnapshot);
    const serialized = JSON.stringify(calls[1]!.report);
    for (const fixtureValue of [
      tenantId,
      reviewRunId,
      artifactId,
      snapshotId,
      headSha,
      blobA,
      blobB,
      configAlpha,
      configBeta,
      'cfg-alpha-private',
      'cfg-beta-private',
      'SF:',
      'end_of_record',
    ]) {
      expect(serialized).not.toContain(fixtureValue);
    }
    expect(ingestions).toHaveLength(5);
    expect(executions).toHaveLength(4);
    expect(store.bytesUsed).toBe(bytesAfterFailure);
    calls[1]!.resolve();
    expect(await secondDelivery).toEqual({ status: 'delivered', report: secondSnapshot });
  });
});
