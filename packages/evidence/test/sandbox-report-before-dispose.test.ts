import { describe, expect, it, vi } from 'vitest';
import {
  createOfflineToolPackExecutor,
  type SandboxPackBackend,
  type SandboxPackSession,
} from '../src/sandbox-pack-executor.js';
import { runToolPackReport, type ToolPackRequest } from '../src/tool-pack-runner.js';
import type { EvidenceRuntime } from '../src/runtime.js';

const budgets = {
  cpuMillis: 1000,
  memoryBytes: 64_000_000,
  filesystemBytes: 128_000_000,
  timeMillis: 10_000,
};
const snapshot = {
  tenantId: '11111111-1111-1111-1111-111111111111',
  reviewRunId: '22222222-2222-2222-2222-222222222222',
  headSha: 'a'.repeat(40),
  snapshotId: '44444444-4444-4444-4444-444444444444',
  contentHash: 'b'.repeat(64),
};
const request: ToolPackRequest = {
  pack: { schemaVersion: 1, tools: { example: { version: '1.2.3', normalizer: 'junit' } } },
  toolId: 'example',
  version: '1.2.3',
  configurationRef: 'trusted-config-v3',
  snapshot,
  binding: {
    tenantId: snapshot.tenantId,
    reviewRunId: snapshot.reviewRunId,
    artifactId: '33333333-3333-3333-3333-333333333333',
    headSha: snapshot.headSha,
  },
  expiresAt: '2030-01-01T00:00:00.000Z',
  changedFiles: [],
};
const visible = new TextEncoder().encode(
  JSON.stringify({
    version: '2.1.0',
    runs: [{ tool: { driver: { name: 'example' } }, results: [] }],
  }),
);

describe('sandbox report snapshot before disposal', () => {
  it('ingests only the visible slice captured before cleanup mutates its backing buffer', async () => {
    const backing = new Uint8Array(visible.length + 8).fill(0x7f);
    backing.set(visible, 4);
    const reportView = backing.subarray(4, 4 + visible.length);
    const session: SandboxPackSession = {
      isolation: 'gvisor',
      snapshotBinding: { snapshotId: snapshot.snapshotId, contentHash: snapshot.contentHash },
      run: vi.fn(async () => ({
        status: 'succeeded' as const,
        report: reportView,
        repositoryRoot: '/trusted/checkout',
      })),
      dispose: vi.fn(async () => {
        backing.fill(0);
      }),
    };
    const backend: SandboxPackBackend = { acquire: vi.fn(async () => session) };
    const ingested: Parameters<EvidenceRuntime['ingest']>[0][] = [];
    const ingest = vi.fn(async (input: Parameters<EvidenceRuntime['ingest']>[0]) => {
      ingested.push(input);
      return {} as Awaited<ReturnType<EvidenceRuntime['ingest']>>;
    });
    const execute = createOfflineToolPackExecutor({ backend, budgets });

    await runToolPackReport(request, { execute, ingest });

    expect(session.dispose).toHaveBeenCalledOnce();
    expect(ingest).toHaveBeenCalledOnce();
    const input = ingested[0];
    expect(input && 'report' in input ? input.report.bytes : undefined).toEqual(visible);
    expect(input && 'report' in input ? input.report.options?.repositoryRoot : undefined).toBe(
      '/trusted/checkout',
    );
  });
});
