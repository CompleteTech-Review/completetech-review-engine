import { describe, expect, it, vi } from 'vitest';
import { createCachedToolPackExecutor } from '../src/cached-pack-executor.js';
import {
  runToolPackReport,
  type ToolPackPorts,
  type ToolPackRequest,
} from '../src/tool-pack-runner.js';
import { MemoryToolResultStore } from '../src/tool-result-cache.js';
import type { EvidenceRuntime } from '../src/runtime.js';

const report = new TextEncoder().encode(
  JSON.stringify([{ filePath: 'src/a.ts', messages: [], errorCount: 0, warningCount: 0 }]),
);
const tenantId = '11111111-1111-1111-1111-111111111111';
const reportBytes = new Uint8Array(4 * 1024 * 1024 + 1);
const configDigest = 'a'.repeat(64);

function request(options: { artifactId?: string; contentHash?: string } = {}): ToolPackRequest {
  return {
    pack: { schemaVersion: 1, tools: { eslint: { version: '1.2.3', normalizer: 'eslint-json' } } },
    toolId: 'eslint',
    version: '1.2.3',
    configurationRef: 'trusted-config-ref',
    snapshot: {
      tenantId,
      reviewRunId: '22222222-2222-2222-2222-222222222222',
      headSha: 'c'.repeat(40),
      snapshotId: '44444444-4444-4444-4444-444444444444',
      contentHash: options.contentHash ?? 'b'.repeat(64),
    },
    binding: {
      tenantId,
      reviewRunId: '22222222-2222-2222-2222-222222222222',
      artifactId: options.artifactId ?? '33333333-3333-3333-3333-333333333333',
      headSha: 'c'.repeat(40),
    },
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles: [],
  };
}

type IngestInput = Parameters<EvidenceRuntime['ingest']>[0];

function harness(executor: ToolPackPorts['execute'], maxBytes = 1024 * 1024) {
  const store = new MemoryToolResultStore(maxBytes * 4);
  const digests = vi.fn((input: Parameters<ToolPackPorts['execute']>[0]) => ({
    configDigest,
    blobDigest: input.snapshot.contentHash,
  }));
  const cachedExecute = createCachedToolPackExecutor({
    store,
    resolveDigests: digests,
    execute: executor,
  });
  const ingested: IngestInput[] = [];
  const ingest = vi.fn(async (input: IngestInput) => {
    ingested.push(input);
    return { format: 'eslint-json' } as never;
  });
  const run = (value: ToolPackRequest, signal?: AbortSignal) =>
    runToolPackReport(value, { execute: cachedExecute, ingest }, signal);
  return { store, digests, run, ingested, ingest };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('cached tool pack executor', () => {
  it('shares self-contained bytes across run bindings and ingests each invocation', async () => {
    const execute = vi.fn(async () => ({ status: 'succeeded' as const, report }));
    const h = harness(execute);
    const first = request();
    const second = request({ artifactId: '66666666-6666-6666-6666-666666666666' });

    await h.run(first);
    await h.run(second);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(h.ingest).toHaveBeenCalledTimes(2);
    expect(h.ingested.map(({ binding }) => binding)).toEqual([first.binding, second.binding]);
    expect(h.store.metrics('eslint')).toEqual({ hits: 1, misses: 1, evictions: 0 });
  });

  it('misses when the trusted configuration or exact snapshot digest changes', async () => {
    let selectedConfig = configDigest;
    const execute = vi.fn(async () => ({ status: 'succeeded' as const, report }));
    const h = harness(execute);
    h.digests.mockImplementation((input) => ({
      configDigest: selectedConfig,
      blobDigest: input.snapshot.contentHash,
    }));

    await h.run(request());
    selectedConfig = 'd'.repeat(64);
    await h.run(request());
    await h.run(request({ contentHash: 'e'.repeat(64) }));

    expect(execute).toHaveBeenCalledTimes(3);
  });

  it('honors cancellation and never stores a cancelled execution', async () => {
    const controller = new AbortController();
    const execute = vi.fn(async (_input, signal?: AbortSignal) => {
      controller.abort();
      expect(signal).toBe(controller.signal);
      return { status: 'succeeded' as const, report };
    });
    const h = harness(execute);

    await expect(h.run(request(), controller.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    expect(h.ingest).not.toHaveBeenCalled();
    expect(h.store.bytesUsed).toBe(0);
  });

  it('keeps a successful sibling when the cancelled overlapping miss settles last', async () => {
    const cancelledGate = deferred<void>();
    const successfulGate = deferred<void>();
    const cancelledReport = new TextEncoder().encode('cancelled sibling bytes');
    const successfulReport = new TextEncoder().encode('successful sibling bytes');
    const controller = new AbortController();
    const execute = vi
      .fn()
      .mockImplementationOnce(async () => {
        await cancelledGate.promise;
        return { status: 'succeeded' as const, report: cancelledReport };
      })
      .mockImplementationOnce(async () => {
        await successfulGate.promise;
        return { status: 'succeeded' as const, report: successfulReport };
      });
    const h = harness(execute);
    const cancelled = request();
    const successful = request({ artifactId: '66666666-6666-6666-6666-666666666666' });

    const cancelledRun = h.run(cancelled, controller.signal);
    const successfulRun = h.run(successful);
    successfulGate.resolve();
    await successfulRun;
    controller.abort();
    cancelledGate.resolve();
    await expect(cancelledRun).rejects.toMatchObject({ reason: 'cancelled' });

    const third = request({ artifactId: '77777777-7777-7777-7777-777777777777' });
    await h.run(third);

    expect(execute).toHaveBeenCalledTimes(2);
    expect(h.ingested.map(({ binding }) => binding)).toEqual([successful.binding, third.binding]);
    expect(h.ingested.map(({ report: ingestedReport }) => ingestedReport?.bytes)).toEqual([
      successfulReport,
      successfulReport,
    ]);
    expect(h.store.bytesUsed).toBe(successfulReport.byteLength);
    expect(h.store.metrics('eslint')).toEqual({ hits: 1, misses: 2, evictions: 0 });
  });

  it('does not let a cancelled overlapping miss seed the cache when it settles first', async () => {
    const cancelledGate = deferred<void>();
    const successfulGate = deferred<void>();
    const cancelledReport = new TextEncoder().encode('cancelled sibling bytes');
    const successfulReport = new TextEncoder().encode('successful sibling bytes');
    const controller = new AbortController();
    const execute = vi
      .fn()
      .mockImplementationOnce(async () => {
        await cancelledGate.promise;
        return { status: 'succeeded' as const, report: cancelledReport };
      })
      .mockImplementationOnce(async () => {
        await successfulGate.promise;
        return { status: 'succeeded' as const, report: successfulReport };
      });
    const h = harness(execute);
    const cancelled = request();
    const successful = request({ artifactId: '66666666-6666-6666-6666-666666666666' });

    const cancelledRun = h.run(cancelled, controller.signal);
    const successfulRun = h.run(successful);
    controller.abort();
    cancelledGate.resolve();
    await expect(cancelledRun).rejects.toMatchObject({ reason: 'cancelled' });
    successfulGate.resolve();
    await successfulRun;

    const third = request({ artifactId: '77777777-7777-7777-7777-777777777777' });
    await h.run(third);

    expect(execute).toHaveBeenCalledTimes(2);
    expect(h.ingested.map(({ binding }) => binding)).toEqual([successful.binding, third.binding]);
    expect(h.ingested.map(({ report: ingestedReport }) => ingestedReport?.bytes)).toEqual([
      successfulReport,
      successfulReport,
    ]);
    expect(h.store.bytesUsed).toBe(successfulReport.byteLength);
    expect(h.store.metrics('eslint')).toEqual({ hits: 1, misses: 2, evictions: 0 });
  });

  it('lets the runner reject cached bytes above the current invocation limit', async () => {
    const execute = vi.fn(async () => ({ status: 'succeeded' as const, report: reportBytes }));
    const store = new MemoryToolResultStore(reportBytes.byteLength);
    const key = {
      tenantId,
      toolId: 'eslint',
      version: '1.2.3',
      configDigest,
      blobDigest: 'b'.repeat(64),
    };
    store.put(key, reportBytes);
    const cachedExecute = createCachedToolPackExecutor({
      store,
      resolveDigests: () => ({ configDigest, blobDigest: key.blobDigest }),
      execute,
    });
    const ingest = vi.fn(async () => ({ format: 'eslint-json' }) as never);

    await expect(
      runToolPackReport(request(), { execute: cachedExecute, ingest }),
    ).rejects.toMatchObject({ reason: 'invalid_report' });
    expect(execute).not.toHaveBeenCalled();
    expect(ingest).not.toHaveBeenCalled();
  });

  it('does not retain oversized or repository-root-dependent misses', async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce({ status: 'succeeded' as const, report: reportBytes })
      .mockResolvedValueOnce({
        status: 'succeeded' as const,
        report,
        repositoryRoot: '/trusted/root',
      })
      .mockResolvedValue({ status: 'succeeded' as const, report });
    const h = harness(execute);

    await expect(h.run(request())).rejects.toMatchObject({ reason: 'invalid_report' });
    await h.run(request());
    await h.run(request());

    expect(execute).toHaveBeenCalledTimes(3);
    expect(h.store.bytesUsed).toBe(report.byteLength);
  });

  it('retries after a failed first execution without caching failure', async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce({ status: 'failed' as const })
      .mockResolvedValue({ status: 'succeeded' as const, report });
    const h = harness(execute);

    await expect(h.run(request())).rejects.toMatchObject({ reason: 'execution_failed' });
    await expect(h.run(request())).resolves.toBeDefined();

    expect(execute).toHaveBeenCalledTimes(2);
    expect(h.ingest).toHaveBeenCalledTimes(1);
  });
});
