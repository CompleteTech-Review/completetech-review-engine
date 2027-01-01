import { describe, expect, it, vi } from 'vitest';
import { createCachedToolPackExecutor } from '../src/cached-pack-executor.js';
import {
  createLimitedToolPackExecutor,
  type ResourceLimit,
  type TrustedIsolationRunner,
} from '../src/limited-tool-executor.js';
import { runToolPackReport, type ToolPackRequest } from '../src/tool-pack-runner.js';
import { MemoryToolResultStore } from '../src/tool-result-cache.js';

const tenantId = '11111111-1111-4111-8111-111111111111';
const reviewRunId = '22222222-2222-4222-8222-222222222222';
const artifactId = '33333333-3333-4333-8333-333333333333';
const snapshotId = '44444444-4444-4444-8444-444444444444';
const contentHash = 'a'.repeat(64);
const report = new TextEncoder().encode('SF:src/index.ts\nDA:1,1\nend_of_record\n');
const budgets = {
  cpuMillis: 100,
  memoryBytes: 1024,
  filesystemBytes: 2048,
  elapsedMilliseconds: 300,
};
const request: ToolPackRequest = {
  pack: { schemaVersion: 1, tools: { lint: { version: '1.0.0', normalizer: 'lcov' } } },
  toolId: 'lint',
  version: '1.0.0',
  configurationRef: 'trusted-config',
  snapshot: { tenantId, reviewRunId, headSha: 'b'.repeat(40), snapshotId, contentHash },
  binding: { tenantId, reviewRunId, artifactId, headSha: 'b'.repeat(40) },
  expiresAt: '2030-01-01T00:00:00.000Z',
  changedFiles: [{ path: 'src/index.ts', lines: [{ start: 1, end: 1 }] }],
};

function setup(run: TrustedIsolationRunner['run']) {
  const store = new MemoryToolResultStore(4096);
  const ingest = vi.fn(async () => ({ recorded: true }) as never);
  const runner = { run } satisfies TrustedIsolationRunner;
  const limited = createLimitedToolPackExecutor({ runner, budgets });
  const execute = createCachedToolPackExecutor({
    store,
    resolveDigests: () => ({ configDigest: 'c'.repeat(64), blobDigest: contentHash }),
    execute: limited,
  });
  return { store, ingest, execute };
}

describe('limited tool executor', () => {
  it.each<ResourceLimit>(['cpu', 'memory', 'filesystem', 'elapsed'])(
    'rejects an otherwise valid report with a %s limit violation before ingestion or caching',
    async (limit) => {
      const run = vi.fn(async () => ({
        completed: true as const,
        violations: [limit],
        report,
        reason: 'limit reached with raw report bytes',
      }));
      const { store, ingest, execute } = setup(run);

      await expect(runToolPackReport(request, { execute, ingest })).rejects.toMatchObject({
        reason: 'execution_failed',
      });
      expect(ingest).not.toHaveBeenCalled();
      expect(store.bytesUsed).toBe(0);
      expect(run).toHaveBeenCalledWith(
        expect.objectContaining({ toolId: 'lint' }),
        budgets,
        undefined,
      );
      expect(
        JSON.stringify(
          await execute({
            toolId: 'lint',
            version: '1.0.0',
            configurationRef: 'trusted-config',
            snapshot: request.snapshot,
            maxReportBytes: 1000,
          }),
        ),
      ).not.toContain('raw report bytes');
    },
  );

  it('ingests and caches a completed report when no limit was violated', async () => {
    const run = vi.fn(async () => ({ completed: true as const, violations: [], report }));
    const { store, ingest, execute } = setup(run);

    await runToolPackReport(request, { execute, ingest });
    await runToolPackReport(request, { execute, ingest });

    expect(ingest).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenCalledTimes(1);
    expect(store.bytesUsed).toBe(report.byteLength);
  });

  it.each(['incomplete termination', 'timeout'])('does not accept %s output', async (label) => {
    const run = vi.fn(async () => ({ completed: false as const, violations: [], report }));
    const { store, ingest, execute } = setup(run);

    await expect(runToolPackReport(request, { execute, ingest })).rejects.toMatchObject({
      reason: 'execution_failed',
    });
    expect(ingest).not.toHaveBeenCalled();
    expect(store.bytesUsed).toBe(0);
    expect(label).toBeTruthy();
  });

  it('discards a late positive completion after cancellation', async () => {
    const controller = new AbortController();
    let finish!: (value: {
      completed: boolean;
      violations: readonly ResourceLimit[];
      report: Uint8Array;
    }) => void;
    const run = vi.fn(
      () =>
        new Promise<{
          completed: boolean;
          violations: readonly ResourceLimit[];
          report: Uint8Array;
        }>((resolve) => {
          finish = resolve;
        }),
    );
    const { store, ingest, execute } = setup(run);
    const pending = runToolPackReport(request, { execute, ingest }, controller.signal);
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    controller.abort();
    finish({ completed: true, violations: [], report });

    await expect(pending).rejects.toMatchObject({ reason: 'cancelled' });
    expect(ingest).not.toHaveBeenCalled();
    expect(store.bytesUsed).toBe(0);
  });
});
