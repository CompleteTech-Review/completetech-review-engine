import { describe, expect, it, vi } from 'vitest';
import {
  createOfflineToolPackExecutor,
  type SandboxPackBackend,
  type SandboxPackSession,
} from '../src/sandbox-pack-executor.js';
import { runToolPackReport, type ToolPackRequest } from '../src/tool-pack-runner.js';
import type { EvidenceRuntime } from '../src/runtime.js';
import { SARIF_MAX_BYTES } from '../src/sarif.js';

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
  pack: { schemaVersion: 1, tools: { example: { version: '1.2.3', normalizer: 'sarif' } } },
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

function makeHarness(
  report: Uint8Array,
  options: {
    readonly onDispose?: () => Promise<void> | void;
    readonly repositoryRoot?: string;
  } = {},
) {
  const dispose = vi.fn(async () => {
    await options.onDispose?.();
  });
  const session: SandboxPackSession = {
    isolation: 'gvisor',
    snapshotBinding: { snapshotId: snapshot.snapshotId, contentHash: snapshot.contentHash },
    run: vi.fn(async () => ({
      status: 'succeeded' as const,
      report,
      ...(options.repositoryRoot === undefined ? {} : { repositoryRoot: options.repositoryRoot }),
    })),
    dispose,
  };
  const backend: SandboxPackBackend = { acquire: vi.fn(async () => session) };
  const ingested: Parameters<EvidenceRuntime['ingest']>[0][] = [];
  const ingest = vi.fn(async (input: Parameters<EvidenceRuntime['ingest']>[0]) => {
    ingested.push(input);
    return {} as Awaited<ReturnType<EvidenceRuntime['ingest']>>;
  });
  const execute = createOfflineToolPackExecutor({ backend, budgets });
  return { backend, session, dispose, ingest, ingested, execute };
}

describe('sandbox report copy limit', () => {
  it('copies and ingests a report at the exact byte limit across disposal', async () => {
    const backing = new Uint8Array(SARIF_MAX_BYTES).fill(0x41);
    const h = makeHarness(backing, {
      onDispose: () => {
        backing.fill(0);
      },
      repositoryRoot: '/trusted/checkout',
    });

    await runToolPackReport(request, { execute: h.execute, ingest: h.ingest });

    expect(h.dispose).toHaveBeenCalledOnce();
    expect(h.ingest).toHaveBeenCalledOnce();
    const input = h.ingested[0];
    expect(input && 'sarif' in input ? input.sarif.byteLength : undefined).toBe(SARIF_MAX_BYTES);
    expect(input && 'sarif' in input ? input.sarif[0] : undefined).toBe(0x41);
    expect(input && 'sarif' in input ? input.sarif[SARIF_MAX_BYTES - 1] : undefined).toBe(0x41);
  });

  it('rejects one byte over the limit without slicing the large view, disposes once, and never ingests', async () => {
    const backing = new Uint8Array(SARIF_MAX_BYTES + 1).fill(0x42);
    const sliceSpy = vi.spyOn(Uint8Array.prototype, 'slice');
    try {
      const h = makeHarness(backing, {
        onDispose: () => {
          backing.fill(0);
        },
      });

      await expect(
        runToolPackReport(request, { execute: h.execute, ingest: h.ingest }),
      ).rejects.toMatchObject({ reason: 'invalid_report' });

      expect(sliceSpy).not.toHaveBeenCalled();
      expect(h.dispose).toHaveBeenCalledOnce();
      expect(h.ingest).not.toHaveBeenCalled();
    } finally {
      sliceSpy.mockRestore();
    }
  });

  it('uses the intrinsic view byteLength even when an own byteLength getter reports a small value', async () => {
    const oversized = new Uint8Array(SARIF_MAX_BYTES + 1).fill(0x43);
    Object.defineProperty(oversized, 'byteLength', { value: 16 });
    const sliceSpy = vi.spyOn(Uint8Array.prototype, 'slice');
    try {
      const h = makeHarness(oversized);

      await expect(
        runToolPackReport(request, { execute: h.execute, ingest: h.ingest }),
      ).rejects.toMatchObject({ reason: 'invalid_report' });

      expect(sliceSpy).not.toHaveBeenCalled();
      expect(h.dispose).toHaveBeenCalledOnce();
      expect(h.ingest).not.toHaveBeenCalled();
    } finally {
      sliceSpy.mockRestore();
    }
  });

  it('rejects an empty report without slicing, disposes once, and never ingests', async () => {
    const empty = new Uint8Array(0);
    const sliceSpy = vi.spyOn(Uint8Array.prototype, 'slice');
    try {
      const h = makeHarness(empty);

      await expect(
        runToolPackReport(request, { execute: h.execute, ingest: h.ingest }),
      ).rejects.toMatchObject({ reason: 'invalid_report' });

      expect(sliceSpy).not.toHaveBeenCalled();
      expect(h.dispose).toHaveBeenCalledOnce();
      expect(h.ingest).not.toHaveBeenCalled();
    } finally {
      sliceSpy.mockRestore();
    }
  });

  it('copies a small subarray backed by a large buffer and keeps ownership after disposal clears it', async () => {
    const visible = new TextEncoder().encode('{"version":"2.1.0","runs":[]}');
    const backing = new Uint8Array(SARIF_MAX_BYTES + 64).fill(0x7f);
    backing.set(visible, 32);
    const view = backing.subarray(32, 32 + visible.length);
    const h = makeHarness(view, {
      onDispose: () => {
        backing.fill(0);
      },
    });

    await runToolPackReport(request, { execute: h.execute, ingest: h.ingest });

    expect(h.dispose).toHaveBeenCalledOnce();
    expect(h.ingest).toHaveBeenCalledOnce();
    const input = h.ingested[0];
    expect(input && 'sarif' in input ? input.sarif : undefined).toEqual(visible);
  });

  it('propagates disposal failure as execution_failed even when the report is oversized', async () => {
    const oversized = new Uint8Array(SARIF_MAX_BYTES + 1).fill(0x44);
    const sliceSpy = vi.spyOn(Uint8Array.prototype, 'slice');
    try {
      const h = makeHarness(oversized, {
        onDispose: async () => {
          throw new Error('cleanup failed');
        },
      });

      await expect(
        runToolPackReport(request, { execute: h.execute, ingest: h.ingest }),
      ).rejects.toMatchObject({ reason: 'execution_failed' });

      expect(sliceSpy).not.toHaveBeenCalled();
      expect(h.dispose).toHaveBeenCalledOnce();
      expect(h.ingest).not.toHaveBeenCalled();
    } finally {
      sliceSpy.mockRestore();
    }
  });
});
