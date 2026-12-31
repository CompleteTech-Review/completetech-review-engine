import { describe, expect, it, vi } from 'vitest';
import {
  createOfflineToolPackExecutor,
  type SandboxPackBackend,
  type SandboxPackRequest,
  type SandboxPackSession,
} from '../src/sandbox-pack-executor.js';
import {
  runToolPackReport,
  ToolPackRunnerError,
  type ToolPackRequest,
} from '../src/tool-pack-runner.js';
import type { EvidenceRuntime } from '../src/runtime.js';
import { SARIF_MAX_BYTES } from '../src/sarif.js';

const binding = {
  tenantId: '11111111-1111-1111-1111-111111111111',
  reviewRunId: '22222222-2222-2222-2222-222222222222',
  artifactId: '33333333-3333-3333-3333-333333333333',
  headSha: 'a'.repeat(40),
};
const snapshot = {
  tenantId: binding.tenantId,
  reviewRunId: binding.reviewRunId,
  headSha: binding.headSha,
  snapshotId: '44444444-4444-4444-4444-444444444444',
  contentHash: 'b'.repeat(64),
};
const budgets = {
  cpuMillis: 1000,
  memoryBytes: 64_000_000,
  filesystemBytes: 128_000_000,
  timeMillis: 10_000,
};
const request: ToolPackRequest = {
  pack: { schemaVersion: 1, tools: { example: { version: '1.2.3', normalizer: 'sarif' } } },
  toolId: 'example',
  version: '1.2.3',
  configurationRef: 'trusted-config-v3',
  snapshot,
  binding,
  expiresAt: '2030-01-01T00:00:00.000Z',
  changedFiles: [{ path: 'src/a.ts', lines: [{ start: 1, end: 1 }] }],
};
const report = new TextEncoder().encode(
  JSON.stringify({
    version: '2.1.0',
    runs: [{ tool: { driver: { name: 'example', version: '1.2.3' } }, results: [] }],
  }),
);

function harness(
  run: SandboxPackSession['run'] = vi.fn(async () => ({ status: 'succeeded' as const, report })),
) {
  const requests: SandboxPackRequest[] = [];
  const dispose = vi.fn(async () => undefined);
  const session: SandboxPackSession = {
    isolation: 'microvm',
    snapshotBinding: { snapshotId: snapshot.snapshotId, contentHash: snapshot.contentHash },
    run,
    dispose,
  };
  const backend: SandboxPackBackend = {
    acquire: vi.fn(async (value) => {
      requests.push(value);
      return session;
    }),
  };
  const ingest = vi.fn(async () => ({}) as Awaited<ReturnType<EvidenceRuntime['ingest']>>);
  const execute = createOfflineToolPackExecutor({ backend, budgets });
  return { requests, dispose, session, backend, ingest, execute };
}

describe('offline sandbox tool-pack executor', () => {
  it('sends only pinned fields and explicit sandbox restrictions, then disposes', async () => {
    const h = harness();
    await runToolPackReport(request, { execute: h.execute, ingest: h.ingest });
    expect(h.requests).toEqual([
      {
        tool: { id: 'example', version: '1.2.3' },
        configurationRef: 'trusted-config-v3',
        snapshot: {
          snapshotId: snapshot.snapshotId,
          contentHash: snapshot.contentHash,
          tenantId: snapshot.tenantId,
          reviewRunId: snapshot.reviewRunId,
          headSha: snapshot.headSha,
          access: 'read-only',
        },
        scratch: { access: 'read-write', fresh: true },
        maxReportBytes: expect.any(Number),
        budgets,
        egress: 'proxy-only',
      },
    ]);
    expect(Object.keys(h.requests[0]!)).toEqual([
      'tool',
      'configurationRef',
      'snapshot',
      'scratch',
      'maxReportBytes',
      'budgets',
      'egress',
    ]);
    expect(h.dispose).toHaveBeenCalledOnce();
  });

  it('keeps concurrent runs on separate acquired sessions', async () => {
    const sessions: SandboxPackSession[] = [];
    const backend: SandboxPackBackend = {
      acquire: vi.fn(async (value) => {
        const session: SandboxPackSession = {
          isolation: 'gvisor',
          snapshotBinding: {
            snapshotId: value.snapshot.snapshotId,
            contentHash: value.snapshot.contentHash,
          },
          run: vi.fn(async () => ({ status: 'succeeded' as const, report })),
          dispose: vi.fn(async () => undefined),
        };
        sessions.push(session);
        await Promise.resolve();
        return session;
      }),
    };
    const ingest = vi.fn(async () => ({}) as Awaited<ReturnType<EvidenceRuntime['ingest']>>);
    const execute = createOfflineToolPackExecutor({ backend, budgets });
    await Promise.all([
      runToolPackReport(request, { execute, ingest }),
      runToolPackReport(request, { execute, ingest }),
    ]);
    expect(sessions).toHaveLength(2);
    expect(sessions[0]).not.toBe(sessions[1]);
    for (const session of sessions) expect(session.dispose).toHaveBeenCalledOnce();
    expect(ingest).toHaveBeenCalledTimes(2);
  });

  it('refuses unconfirmed isolation or snapshot binding before work', async () => {
    const h = harness();
    const bad: SandboxPackSession = {
      ...h.session,
      isolation: 'gvisor',
      snapshotBinding: { snapshotId: snapshot.snapshotId, contentHash: 'c'.repeat(64) },
    };
    vi.mocked(h.backend.acquire).mockResolvedValueOnce(bad);
    await expect(
      runToolPackReport(request, { execute: h.execute, ingest: h.ingest }),
    ).rejects.toMatchObject({ reason: 'execution_failed' });
    expect(bad.run).not.toHaveBeenCalled();
    expect(bad.dispose).toHaveBeenCalledOnce();
    expect(h.ingest).not.toHaveBeenCalled();
  });

  it('disposes after a failed start and does not ingest', async () => {
    const h = harness(
      vi.fn(async () => {
        throw new Error('start failed');
      }),
    );
    await expect(
      runToolPackReport(request, { execute: h.execute, ingest: h.ingest }),
    ).rejects.toMatchObject({ reason: 'execution_failed' });
    expect(h.dispose).toHaveBeenCalledOnce();
    expect(h.ingest).not.toHaveBeenCalled();
  });

  it('disposes on cancellation and ignores a late report', async () => {
    type RunResult = Awaited<ReturnType<SandboxPackSession['run']>>;
    let finish!: (value: RunResult) => void;
    const h = harness(
      vi.fn(
        () =>
          new Promise<RunResult>((resolve) => {
            finish = resolve;
          }),
      ),
    );
    const controller = new AbortController();
    const running = runToolPackReport(
      request,
      { execute: h.execute, ingest: h.ingest },
      controller.signal,
    );
    await Promise.resolve();
    await Promise.resolve();
    controller.abort();
    await expect(running).rejects.toBeInstanceOf(ToolPackRunnerError);
    expect(h.dispose).toHaveBeenCalledOnce();
    finish({ status: 'succeeded', report });
    await Promise.resolve();
    expect(h.ingest).not.toHaveBeenCalled();
  });

  it('propagates cleanup failure without ingesting', async () => {
    const h = harness();
    vi.mocked(h.session.dispose).mockRejectedValueOnce(new Error('cleanup failed'));
    await expect(
      runToolPackReport(request, { execute: h.execute, ingest: h.ingest }),
    ).rejects.toMatchObject({ reason: 'execution_failed' });
    expect(h.ingest).not.toHaveBeenCalled();
  });

  it('lets the runner reject oversized reports before ingestion and still disposes', async () => {
    const h = harness(
      vi.fn(async () => ({
        status: 'succeeded' as const,
        report: new Uint8Array(SARIF_MAX_BYTES + 1),
      })),
    );
    await expect(
      runToolPackReport(request, { execute: h.execute, ingest: h.ingest }),
    ).rejects.toMatchObject({ reason: 'invalid_report' });
    expect(h.dispose).toHaveBeenCalledOnce();
    expect(h.ingest).not.toHaveBeenCalled();
  });
});
