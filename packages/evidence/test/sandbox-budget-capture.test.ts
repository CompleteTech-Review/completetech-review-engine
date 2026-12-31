import { describe, expect, it, vi } from 'vitest';
import {
  createOfflineToolPackExecutor,
  type SandboxPackBackend,
  type SandboxPackRequest,
  type SandboxPackSession,
  type ToolPackBudgets,
} from '../src/sandbox-pack-executor.js';
import { runToolPackReport, type ToolPackRequest } from '../src/tool-pack-runner.js';
import type { EvidenceRuntime } from '../src/runtime.js';

const valid = {
  cpuMillis: 1000,
  memoryBytes: 64_000_000,
  filesystemBytes: 128_000_000,
  timeMillis: 10_000,
};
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
const request: ToolPackRequest = {
  pack: { schemaVersion: 1, tools: { example: { version: '1.2.3', normalizer: 'sarif' } } },
  toolId: 'example',
  version: '1.2.3',
  configurationRef: 'trusted-config-v3',
  snapshot,
  binding,
  expiresAt: '2030-01-01T00:00:00.000Z',
  changedFiles: [],
};
const report = new TextEncoder().encode(
  JSON.stringify({
    version: '2.1.0',
    runs: [{ tool: { driver: { name: 'example' } }, results: [] }],
  }),
);

function backendHarness() {
  const acquire = vi.fn(async (_request: SandboxPackRequest): Promise<SandboxPackSession> => ({
    isolation: 'microvm',
    snapshotBinding: { snapshotId: snapshot.snapshotId, contentHash: snapshot.contentHash },
    run: vi.fn(async () => ({ status: 'succeeded' as const, report })),
    dispose: vi.fn(async () => undefined),
  }));
  const backend: SandboxPackBackend = { acquire };
  const ingest = vi.fn(async () => ({}) as Awaited<ReturnType<EvidenceRuntime['ingest']>>);
  return { backend, acquire, ingest };
}

describe('offline sandbox budget capture', () => {
  it.each(['cpuMillis', 'memoryBytes', 'filesystemBytes', 'timeMillis'] as const)(
    'rejects a missing %s before acquiring a session',
    (missing) => {
      const configured = { ...valid } as Partial<ToolPackBudgets>;
      delete configured[missing];
      const h = backendHarness();
      expect(() =>
        createOfflineToolPackExecutor({
          backend: h.backend,
          budgets: configured as ToolPackBudgets,
        }),
      ).toThrow(TypeError);
      expect(h.acquire).not.toHaveBeenCalled();
    },
  );

  it.each([0, 0.5, Number.MAX_SAFE_INTEGER + 1])('rejects the invalid amount %s', (amount) => {
    const h = backendHarness();
    expect(() =>
      createOfflineToolPackExecutor({
        backend: h.backend,
        budgets: { ...valid, cpuMillis: amount },
      }),
    ).toThrow(TypeError);
    expect(h.acquire).not.toHaveBeenCalled();
  });

  it('rejects inherited and extra budget fields', () => {
    const h = backendHarness();
    const inherited = Object.assign(Object.create({ cpuMillis: valid.cpuMillis }), {
      memoryBytes: valid.memoryBytes,
      filesystemBytes: valid.filesystemBytes,
      timeMillis: valid.timeMillis,
    });
    expect(() =>
      createOfflineToolPackExecutor({ backend: h.backend, budgets: inherited as ToolPackBudgets }),
    ).toThrow(TypeError);
    expect(() =>
      createOfflineToolPackExecutor({
        backend: h.backend,
        budgets: { ...valid, extra: 1 } as ToolPackBudgets,
      }),
    ).toThrow(TypeError);
    expect(h.acquire).not.toHaveBeenCalled();
  });

  it('reads changing getters once and freezes the captured values across concurrent reports', async () => {
    const h = backendHarness();
    let reads = 0;
    const values = { ...valid };
    const changing = Object.defineProperties(
      {},
      Object.fromEntries(
        Object.entries(valid).map(([key]) => [
          key,
          {
            enumerable: true,
            get: () => (reads++, values[key as keyof typeof values] + reads),
            set: (next: number) => {
              values[key as keyof typeof values] = next;
            },
          },
        ]),
      ),
    ) as ToolPackBudgets;
    const execute = createOfflineToolPackExecutor({ backend: h.backend, budgets: changing });
    expect(reads).toBe(4);
    Object.assign(changing, { cpuMillis: 0, memoryBytes: 0, filesystemBytes: 0, timeMillis: 0 });
    await Promise.all([
      runToolPackReport(request, { execute, ingest: h.ingest }),
      runToolPackReport(request, { execute, ingest: h.ingest }),
    ]);
    expect(h.acquire).toHaveBeenCalledTimes(2);
    for (const [acquired] of h.acquire.mock.calls) {
      expect(acquired.budgets).toEqual({
        cpuMillis: 1001,
        memoryBytes: 64_000_002,
        filesystemBytes: 128_000_003,
        timeMillis: 10_004,
      });
      expect(Object.keys(acquired.budgets)).toEqual([
        'cpuMillis',
        'memoryBytes',
        'filesystemBytes',
        'timeMillis',
      ]);
      expect(Object.isFrozen(acquired.budgets)).toBe(true);
    }
  });
});
