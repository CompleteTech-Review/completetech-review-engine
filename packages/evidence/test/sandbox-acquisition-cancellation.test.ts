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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function makeSession() {
  const session: SandboxPackSession = {
    isolation: 'microvm',
    snapshotBinding: { snapshotId: snapshot.snapshotId, contentHash: snapshot.contentHash },
    run: vi.fn(async () => ({ status: 'succeeded' as const, report })),
    dispose: vi.fn(async () => undefined),
  };
  return session;
}

function ports(backend: SandboxPackBackend) {
  return {
    execute: createOfflineToolPackExecutor({ backend, budgets }),
    ingest: vi.fn(async () => ({}) as Awaited<ReturnType<EvidenceRuntime['ingest']>>),
  };
}

describe('sandbox acquisition cancellation', () => {
  it('does not acquire when already cancelled', async () => {
    const acquire = vi.fn(async (_value: SandboxPackRequest) => makeSession());
    const p = ports({ acquire });
    const controller = new AbortController();
    controller.abort();

    await expect(runToolPackReport(request, p, controller.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    expect(acquire).not.toHaveBeenCalled();
    expect(p.ingest).not.toHaveBeenCalled();
  });

  it('ends a cancelled wait and disposes a session acquired later without running it', async () => {
    const pending = deferred<SandboxPackSession>();
    const late = makeSession();
    const disposed = deferred<void>();
    vi.mocked(late.dispose).mockImplementation(async () => disposed.resolve());
    const acquire = vi.fn((_value: SandboxPackRequest, _signal?: AbortSignal) => pending.promise);
    const p = ports({ acquire });
    const controller = new AbortController();
    const running = runToolPackReport(request, p, controller.signal);
    await Promise.resolve();
    controller.abort();

    await expect(running).rejects.toBeInstanceOf(ToolPackRunnerError);
    expect(p.ingest).not.toHaveBeenCalled();
    pending.resolve(late);
    await disposed.promise;
    expect(late.run).not.toHaveBeenCalled();
    expect(late.dispose).toHaveBeenCalledOnce();
  });

  it('observes a late acquisition rejection after cancellation', async () => {
    const pending = deferred<SandboxPackSession>();
    const acquire = vi.fn(() => pending.promise);
    const p = ports({ acquire });
    const controller = new AbortController();
    const running = runToolPackReport(request, p, controller.signal);
    await Promise.resolve();
    controller.abort();
    await expect(running).rejects.toBeInstanceOf(ToolPackRunnerError);
    pending.reject(new Error('late acquire failure'));
    await Promise.resolve();
    await Promise.resolve();
    expect(p.ingest).not.toHaveBeenCalled();
  });

  it('handles cancellation at the acquisition boundary and lets a sibling run finish', async () => {
    const pending = deferred<SandboxPackSession>();
    const cancelledSession = makeSession();
    const disposed = deferred<void>();
    vi.mocked(cancelledSession.dispose).mockImplementation(async () => disposed.resolve());
    const siblingSession = makeSession();
    const controller = new AbortController();
    let call = 0;
    const backend: SandboxPackBackend = {
      acquire: vi.fn(() => {
        call += 1;
        if (call === 1) {
          controller.abort();
          return pending.promise;
        }
        return Promise.resolve(siblingSession);
      }),
    };
    const p = ports(backend);
    const cancelled = runToolPackReport(request, p, controller.signal);
    await expect(cancelled).rejects.toBeInstanceOf(ToolPackRunnerError);
    const sibling = await runToolPackReport(request, p);
    expect(sibling.evidence).toEqual({});
    pending.resolve(cancelledSession);
    await disposed.promise;
    expect(cancelledSession.run).not.toHaveBeenCalled();
    expect(cancelledSession.dispose).toHaveBeenCalledOnce();
    expect(siblingSession.run).toHaveBeenCalledOnce();
    expect(siblingSession.dispose).toHaveBeenCalledOnce();
    expect(p.ingest).toHaveBeenCalledOnce();
  });

  it('surfaces an ordinary disposal error through the pack runner', async () => {
    const session = makeSession();
    vi.mocked(session.dispose).mockRejectedValueOnce(new Error('dispose failed'));
    const p = ports({ acquire: vi.fn(async () => session) });

    await expect(runToolPackReport(request, p)).rejects.toMatchObject({
      reason: 'execution_failed',
    });
    expect(session.run).toHaveBeenCalledOnce();
    expect(session.dispose).toHaveBeenCalledOnce();
    expect(p.ingest).not.toHaveBeenCalled();
  });
});
