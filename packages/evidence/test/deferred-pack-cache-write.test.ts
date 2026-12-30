import { describe, expect, it, vi } from 'vitest';
import { runCachedToolPackReport } from '../src/deferred-pack-cache-write.js';
import type { ToolPackPorts, ToolPackRequest } from '../src/tool-pack-runner.js';
import { MemoryToolResultStore, type ToolResultStore } from '../src/tool-result-cache.js';
import type { EvidenceRuntime } from '../src/runtime.js';

const report = new TextEncoder().encode(
  JSON.stringify([{ filePath: 'src/a.ts', messages: [], errorCount: 0, warningCount: 0 }]),
);
const invalidReport = new TextEncoder().encode('{ malformed');
const tenantId = '11111111-1111-1111-1111-111111111111';
const configDigest = 'a'.repeat(64);
type IngestInput = Parameters<EvidenceRuntime['ingest']>[0];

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

function harness(
  execute: ToolPackPorts['execute'],
  options: { store?: ToolResultStore; ingest?: (input: IngestInput) => Promise<unknown> } = {},
) {
  const store = options.store ?? new MemoryToolResultStore(1024 * 1024);
  const digests = vi.fn((input: Parameters<ToolPackPorts['execute']>[0]) => ({
    configDigest,
    blobDigest: input.snapshot.contentHash,
  }));
  const ingested: IngestInput[] = [];
  const ingest = vi.fn(async (input: IngestInput) => {
    ingested.push(input);
    return ((await options.ingest?.(input)) ?? { format: 'eslint-json' }) as never;
  });
  const run = (value: ToolPackRequest, signal?: AbortSignal) =>
    runCachedToolPackReport(value, { store, resolveDigests: digests, execute, ingest }, signal);
  return {
    store: store as ToolResultStore & Partial<Pick<MemoryToolResultStore, 'bytesUsed'>>,
    digests,
    run,
    ingested,
    ingest,
  };
}

describe('deferred cached tool pack writes', () => {
  it('does not cache malformed bytes after ingestion fails, then caches a corrected execution', async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce({ status: 'succeeded' as const, report: invalidReport })
      .mockResolvedValue({ status: 'succeeded' as const, report });
    let rejectMalformed = true;
    const h = harness(execute, {
      ingest: async () => {
        if (rejectMalformed) {
          rejectMalformed = false;
          throw new Error('normalization failed');
        }
        return { format: 'eslint-json' };
      },
    });

    await expect(h.run(request())).rejects.toThrow('normalization failed');
    expect(h.store.bytesUsed).toBe(0);
    await h.run(request());
    await h.run(request({ artifactId: '66666666-6666-6666-6666-666666666666' }));

    expect(execute).toHaveBeenCalledTimes(2);
    expect(h.ingested.map(({ binding }) => binding.artifactId)).toEqual([
      '33333333-3333-3333-3333-333333333333',
      '33333333-3333-3333-3333-333333333333',
      '66666666-6666-6666-6666-666666666666',
    ]);
    expect(h.store.bytesUsed).toBe(report.byteLength);
  });

  it('treats shared storage rejection as a miss on the next invocation', async () => {
    const store: ToolResultStore = {
      get: vi.fn(() => undefined),
      put: vi.fn(() => false),
    };
    const execute = vi.fn(async () => ({ status: 'succeeded' as const, report }));
    const h = harness(execute, { store });

    await h.run(request());
    await h.run(request());

    expect(execute).toHaveBeenCalledTimes(2);
    expect(store.put).toHaveBeenCalledTimes(2);
  });

  it('discards staged bytes when cancellation arrives during ingestion', async () => {
    const controller = new AbortController();
    const execute = vi.fn(async () => ({ status: 'succeeded' as const, report }));
    const h = harness(execute, {
      ingest: async () => {
        controller.abort();
        return { format: 'eslint-json' };
      },
    });

    await expect(h.run(request(), controller.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    expect(h.store.bytesUsed).toBe(0);
  });

  it('isolates parallel unrelated keys and returns a valid hit with a fresh binding', async () => {
    const execute = vi.fn(async (input) => ({
      status: 'succeeded' as const,
      report: input.snapshot.contentHash === 'b'.repeat(64) ? report : invalidReport,
    }));
    const h = harness(execute, {
      ingest: async (input) => {
        if (input.binding.artifactId === '77777777-7777-7777-7777-777777777777')
          throw new Error('unrelated key rejected');
        return { format: 'eslint-json' };
      },
    });
    const first = request();
    const differentKey = request({
      artifactId: '77777777-7777-7777-7777-777777777777',
      contentHash: 'd'.repeat(64),
    });

    const results = await Promise.allSettled([h.run(first), h.run(differentKey)]);
    expect(results.map(({ status }) => status)).toEqual(['fulfilled', 'rejected']);
    const freshBinding = request({ artifactId: '88888888-8888-8888-8888-888888888888' });
    await h.run(freshBinding);

    expect(execute).toHaveBeenCalledTimes(2);
    expect(h.ingested.map(({ binding }) => binding.artifactId)).toEqual([
      first.binding.artifactId,
      differentKey.binding.artifactId,
      freshBinding.binding.artifactId,
    ]);
    expect(h.store.bytesUsed).toBe(report.byteLength);
  });
});
