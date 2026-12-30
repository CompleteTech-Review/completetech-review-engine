import { describe, expect, it, vi } from 'vitest';
import { MemoryToolResultStore, getOrExecuteToolResult } from '../src/tool-result-cache.js';
import { runToolPackReport, type ToolPackRequest } from '../src/tool-pack-runner.js';
import type { EvidenceRuntime } from '../src/runtime.js';

const tenantA = '11111111-1111-1111-1111-111111111111';
const tenantB = '55555555-5555-5555-5555-555555555555';
const report = new TextEncoder().encode(
  JSON.stringify([{ filePath: 'src/a.ts', messages: [], errorCount: 0, warningCount: 0 }]),
);
const vitestReport = new TextEncoder().encode(
  JSON.stringify({
    numTotalTestSuites: 0,
    numFailedTestSuites: 0,
    numPassedTestSuites: 0,
    numPendingTestSuites: 0,
    success: true,
    numTotalTests: 0,
    numPassedTests: 0,
    numFailedTests: 0,
    numPendingTests: 0,
    numTodoTests: 0,
    testResults: [],
  }),
);
const configA = 'a'.repeat(64);
const blobA = 'b'.repeat(64);

function request(
  options: {
    tenantId?: string;
    toolId?: string;
    version?: string;
    artifactId?: string;
    expiresAt?: string;
  } = {},
): ToolPackRequest {
  const tenantId = options.tenantId ?? tenantA;
  const toolId = options.toolId ?? 'eslint';
  const version = options.version ?? '1.2.3';
  const value: ToolPackRequest = {
    pack: {
      schemaVersion: 1,
      tools: {
        [toolId]: {
          version,
          normalizer: toolId === 'vitest' ? 'vitest-json' : 'eslint-json',
        },
      },
    },
    toolId,
    version,
    configurationRef: 'trusted-config-ref',
    snapshot: {
      tenantId,
      reviewRunId: '22222222-2222-2222-2222-222222222222',
      headSha: 'c'.repeat(40),
      snapshotId: '44444444-4444-4444-4444-444444444444',
      contentHash: blobA,
    },
    binding: {
      tenantId,
      reviewRunId: '22222222-2222-2222-2222-222222222222',
      artifactId: options.artifactId ?? '33333333-3333-3333-3333-333333333333',
      headSha: 'c'.repeat(40),
    },
    expiresAt: options.expiresAt ?? '2030-01-01T00:00:00.000Z',
    changedFiles: [],
  };
  return value;
}

type TrustedDigests = { configDigest: string; blobDigest: string };
type IngestInput = Parameters<EvidenceRuntime['ingest']>[0];

describe('cached tool pack report executor adapter', () => {
  it('reuses report bytes and ingests each run with its current binding', async () => {
    const firstRequest = request();
    const secondRequest = request({
      artifactId: '66666666-6666-6666-6666-666666666666',
      expiresAt: '2030-01-02T00:00:00.000Z',
    });
    const otherToolRequest = request({ toolId: 'vitest' });
    const store = new MemoryToolResultStore(report.byteLength * 5 + vitestReport.byteLength - 1);
    let failNext = false;
    const execute = vi.fn(async (input: { toolId: string; version: string }) => {
      if (input.version === '1.2.5' && failNext) {
        failNext = false;
        return { status: 'failed' as const };
      }
      return {
        status: 'succeeded' as const,
        report: input.toolId === 'vitest' ? vitestReport : report,
      };
    });
    const ingested: IngestInput[] = [];
    const ingest = vi.fn(async (input: IngestInput) => {
      ingested.push(input);
      return { format: 'eslint-json' } as never;
    });

    const run = (
      current: ToolPackRequest,
      digests: TrustedDigests = { configDigest: configA, blobDigest: blobA },
    ) =>
      runToolPackReport(current, {
        execute: async (input) => {
          const key = {
            tenantId: current.binding.tenantId,
            toolId: current.toolId,
            version: current.version,
            ...digests,
          };
          const result = await getOrExecuteToolResult(store, key, async () => {
            const executed = await execute(input);
            return executed.status === 'succeeded'
              ? { status: 'succeeded' as const, output: executed.report }
              : { status: 'failed' as const };
          });
          return result.status === 'succeeded'
            ? { status: 'succeeded' as const, report: result.output }
            : { status: 'failed' as const };
        },
        ingest,
      });

    await run(firstRequest);
    await run(secondRequest);
    await run(request({ tenantId: tenantB }));
    await run(request({ version: '1.2.4' }));
    await run(request(), { configDigest: 'd'.repeat(64), blobDigest: blobA });
    await run(request(), { configDigest: configA, blobDigest: 'e'.repeat(64) });

    expect(execute).toHaveBeenCalledTimes(5);
    expect(ingest).toHaveBeenCalledTimes(6);
    expect(ingested.slice(0, 2).map(({ binding, expiresAt }) => ({ binding, expiresAt }))).toEqual([
      { binding: firstRequest.binding, expiresAt: firstRequest.expiresAt },
      { binding: secondRequest.binding, expiresAt: secondRequest.expiresAt },
    ]);
    expect(store.metrics('eslint')).toEqual({ hits: 1, misses: 5, evictions: 0 });

    await run(otherToolRequest);
    expect(execute).toHaveBeenCalledTimes(6);
    expect(ingest).toHaveBeenCalledTimes(7);
    expect(store.metrics('eslint')).toEqual({ hits: 1, misses: 5, evictions: 1 });
    expect(store.metrics('vitest')).toEqual({ hits: 0, misses: 1, evictions: 0 });

    const failureRequest = request({ version: '1.2.5' });
    failNext = true;
    await expect(run(failureRequest)).rejects.toMatchObject({ reason: 'execution_failed' });
    await expect(run(failureRequest)).resolves.toBeDefined();
    expect(execute).toHaveBeenCalledTimes(8);
    expect(ingest).toHaveBeenCalledTimes(8);
    expect(store.metrics('eslint')).toEqual({ hits: 1, misses: 7, evictions: 2 });
  });
});
