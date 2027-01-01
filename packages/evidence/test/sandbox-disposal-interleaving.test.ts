import { describe, expect, it, vi } from 'vitest';
import {
  createOfflineToolPackExecutor,
  type SandboxPackBackend,
  type SandboxPackRequest,
  type SandboxPackSession,
} from '../src/sandbox-pack-executor.js';
import { normalizeSarif } from '../src/sarif.js';
import { runToolPackReport, type ToolPackRequest } from '../src/tool-pack-runner.js';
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
  pack: {
    schemaVersion: 1,
    tools: {
      example: { version: '1.2.3', normalizer: 'sarif' },
      sibling: { version: '2.3.4', normalizer: 'sarif' },
    },
  },
  toolId: 'example',
  version: '1.2.3',
  configurationRef: 'trusted-config-v3',
  snapshot,
  binding,
  expiresAt: '2030-01-01T00:00:00.000Z',
  changedFiles: [],
};

function sarif(tool: string, version: string) {
  return new TextEncoder().encode(
    JSON.stringify({
      version: '2.1.0',
      runs: [{ tool: { driver: { name: tool, version } }, results: [] }],
    }),
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function makeSession(tool: string, version: string, dispose: () => Promise<void>) {
  const session: SandboxPackSession = {
    isolation: 'microvm',
    snapshotBinding: { snapshotId: snapshot.snapshotId, contentHash: snapshot.contentHash },
    run: vi.fn(async () => ({ status: 'succeeded' as const, report: sarif(tool, version) })),
    dispose: vi.fn(dispose),
  };
  return session;
}

function forTool(toolId: string, toolVersion: string, artifactId: string): ToolPackRequest {
  return {
    ...request,
    toolId,
    version: toolVersion,
    binding: { ...binding, artifactId },
  };
}

function harness(sessions: SandboxPackSession[]) {
  const acquired: SandboxPackSession[] = [];
  const backend: SandboxPackBackend = {
    acquire: vi.fn(async (_input: SandboxPackRequest) => {
      const session = sessions.shift();
      if (!session) throw new Error('unexpected acquisition');
      acquired.push(session);
      return session;
    }),
  };
  const normalized: Array<{ provenance: unknown; report: unknown }> = [];
  const ingest = vi.fn(async (input: Parameters<EvidenceRuntime['ingest']>[0]) => {
    if ('sarif' in input) {
      normalized.push({
        provenance: input.provenance,
        report: normalizeSarif(input.sarif, input.provenance),
      });
    }
    return {} as Awaited<ReturnType<EvidenceRuntime['ingest']>>;
  });
  const execute = createOfflineToolPackExecutor({ backend, budgets });
  return { acquired, backend, execute, ingest, normalized };
}

describe('sandbox disposal interleaving', () => {
  it.each(['failed cleanup settles first', 'sibling settles first'] as const)(
    'isolates a cancelled run when %s',
    async (order) => {
      const cleanup = deferred<void>();
      const siblingCleanup = deferred<void>();
      const controller = new AbortController();
      const failed = makeSession('example', '1.2.3', () => {
        controller.abort();
        return cleanup.promise;
      });
      const sibling = makeSession('sibling', '2.3.4', () => siblingCleanup.promise);
      const later = makeSession('example', '1.2.3', async () => undefined);
      const h = harness([failed, sibling, later]);

      const cancelled = runToolPackReport(
        forTool('example', '1.2.3', binding.artifactId),
        h,
        controller.signal,
      );
      const siblingRun = runToolPackReport(
        forTool('sibling', '2.3.4', '55555555-5555-5555-5555-555555555555'),
        h,
      );
      await vi.waitFor(() => expect(failed.dispose).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(sibling.dispose).toHaveBeenCalledOnce());

      if (order === 'failed cleanup settles first') {
        cleanup.reject(new Error('sandbox disposal failed'));
        await expect(cancelled).rejects.toMatchObject({ reason: 'cancelled' });
        siblingCleanup.resolve();
        await expect(siblingRun).resolves.toMatchObject({
          receipt: { toolId: 'sibling', version: '2.3.4', snapshot },
        });
      } else {
        siblingCleanup.resolve();
        await expect(siblingRun).resolves.toMatchObject({
          receipt: { toolId: 'sibling', version: '2.3.4', snapshot },
        });
        expect(h.ingest).toHaveBeenCalledOnce();
        cleanup.reject(new Error('sandbox disposal failed'));
        await expect(cancelled).rejects.toMatchObject({ reason: 'cancelled' });
      }

      expect(failed.run).toHaveBeenCalledOnce();
      expect(failed.dispose).toHaveBeenCalledOnce();
      expect(sibling.run).toHaveBeenCalledOnce();
      expect(sibling.dispose).toHaveBeenCalledOnce();
      expect(h.ingest).toHaveBeenCalledOnce();
      expect(h.normalized).toHaveLength(1);
      expect(h.normalized[0]?.provenance).toMatchObject({
        toolName: 'sibling',
        toolVersion: '2.3.4',
        tier: 0,
      });

      const subsequent = await runToolPackReport(
        forTool('example', '1.2.3', '66666666-6666-6666-6666-666666666666'),
        h,
      );
      expect(subsequent.receipt.toolId).toBe('example');
      expect(later.run).toHaveBeenCalledOnce();
      expect(later.dispose).toHaveBeenCalledOnce();
      expect(h.ingest).toHaveBeenCalledTimes(2);
      expect(h.acquired).toEqual([failed, sibling, later]);
    },
  );

  it('ingests both reports on two successful concurrent invocations', async () => {
    const first = makeSession('example', '1.2.3', async () => undefined);
    const sibling = makeSession('sibling', '2.3.4', async () => undefined);
    const h = harness([first, sibling]);

    const results = await Promise.all([
      runToolPackReport(forTool('example', '1.2.3', binding.artifactId), h),
      runToolPackReport(forTool('sibling', '2.3.4', '55555555-5555-5555-5555-555555555555'), h),
    ]);

    expect(results.map(({ receipt }) => receipt.toolId)).toEqual(['example', 'sibling']);
    expect(first.dispose).toHaveBeenCalledOnce();
    expect(sibling.dispose).toHaveBeenCalledOnce();
    expect(h.ingest).toHaveBeenCalledTimes(2);
    expect(h.normalized.map(({ provenance }) => provenance)).toEqual([
      { toolName: 'example', toolVersion: '1.2.3', tier: 0 },
      { toolName: 'sibling', toolVersion: '2.3.4', tier: 0 },
    ]);
  });
});
