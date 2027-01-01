import { describe, expect, it, vi } from 'vitest';
import { createCachedToolPackExecutor } from '../src/cached-pack-executor.js';
import { normalizeToolJson } from '../src/json-normalizer.js';
import {
  createOfflineToolPackExecutor,
  type SandboxPackBackend,
  type SandboxPackRequest,
  type SandboxPackSession,
  type ToolPackBudgets,
} from '../src/sandbox-pack-executor.js';
import {
  runToolPackReport,
  type ToolPackExecution,
  type ToolPackRequest,
} from '../src/tool-pack-runner.js';
import { MemoryToolResultStore } from '../src/tool-result-cache.js';
import type { EvidenceRuntime } from '../src/runtime.js';

const tenantA = '11111111-1111-1111-1111-111111111111';
const tenantB = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const configDigest = 'a'.repeat(64);
const blobA = 'b'.repeat(64);
const report = new TextEncoder().encode(
  JSON.stringify([
    {
      filePath: 'src/a.ts',
      messages: [
        {
          ruleId: 'no-eval',
          severity: 2,
          message: 'Avoid eval',
          line: 8,
          column: 3,
          endLine: 8,
          endColumn: 7,
        },
      ],
      errorCount: 1,
      warningCount: 0,
    },
  ]),
);
const budgets: ToolPackBudgets = {
  cpuMillis: 1000,
  memoryBytes: 64_000_000,
  filesystemBytes: 128_000_000,
  timeMillis: 10_000,
};

function request(options: {
  tenantId?: string;
  runId: string;
  headSha: string;
  snapshotId: string;
  artifactId: string;
  contentHash?: string;
  changedLine: number;
}): ToolPackRequest {
  const tenantId = options.tenantId ?? tenantA;
  return {
    pack: { schemaVersion: 1, tools: { eslint: { version: '1.2.3', normalizer: 'eslint-json' } } },
    toolId: 'eslint',
    version: '1.2.3',
    configurationRef: 'trusted-config-ref',
    snapshot: {
      tenantId,
      reviewRunId: options.runId,
      headSha: options.headSha,
      snapshotId: options.snapshotId,
      contentHash: options.contentHash ?? blobA,
    },
    binding: {
      tenantId,
      reviewRunId: options.runId,
      artifactId: options.artifactId,
      headSha: options.headSha,
    },
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles: [
      { path: 'src/a.ts', lines: [{ start: options.changedLine, end: options.changedLine }] },
    ],
  };
}

type IngestInput = Parameters<EvidenceRuntime['ingest']>[0];
type RecordedIngestion = {
  readonly input: IngestInput;
  readonly normalized: ReturnType<typeof normalizeToolJson>;
};

function harness() {
  const acquired: SandboxPackRequest[] = [];
  const sessions: SandboxPackSession[] = [];
  const backend: SandboxPackBackend = {
    acquire: vi.fn(async (input) => {
      acquired.push(input);
      const session: SandboxPackSession = {
        isolation: 'microvm',
        snapshotBinding: {
          snapshotId: input.snapshot.snapshotId,
          contentHash: input.snapshot.contentHash,
        },
        run: vi.fn(async () => ({ status: 'succeeded' as const, report })),
        dispose: vi.fn(async () => undefined),
      };
      sessions.push(session);
      return session;
    }),
  };
  const ingested: RecordedIngestion[] = [];
  const ingest = vi.fn(async (input: IngestInput) => {
    const toolReport = input.report;
    if (!toolReport || toolReport.kind !== 'tool-json')
      throw new Error('expected tool JSON report');
    ingested.push({
      input,
      normalized: normalizeToolJson(
        toolReport.bytes,
        input.provenance,
        toolReport.changedFiles,
        toolReport.options,
      ),
    });
    return { format: 'eslint-json' } as never;
  });
  const sandboxExecute = createOfflineToolPackExecutor({ backend, budgets });
  const executions: ToolPackExecution[] = [];
  const recordedExecute = vi.fn(async (input: ToolPackExecution) => {
    executions.push(input);
    return sandboxExecute(input);
  });
  return { acquired, sessions, ingested, ingest, executions, recordedExecute };
}

const first = request({
  runId: '22222222-2222-2222-2222-222222222222',
  headSha: 'c'.repeat(40),
  snapshotId: '44444444-4444-4444-4444-444444444444',
  artifactId: '33333333-3333-3333-3333-333333333333',
  changedLine: 3,
});
const second = request({
  runId: '77777777-7777-7777-7777-777777777777',
  headSha: 'd'.repeat(40),
  snapshotId: '88888888-8888-8888-8888-888888888888',
  artifactId: '99999999-9999-9999-9999-999999999999',
  changedLine: 8,
});

describe('sandbox warm report rebinding', () => {
  it('rebinds cached root-independent bytes to the current admitted snapshot and changed lines', async () => {
    const h = harness();
    const store = new MemoryToolResultStore(1024 * 1024);
    const cachedExecute = createCachedToolPackExecutor({
      store,
      resolveDigests: (input) => ({
        configDigest,
        blobDigest: input.snapshot.contentHash,
      }),
      execute: h.recordedExecute,
    });
    const run = (value: ToolPackRequest) =>
      runToolPackReport(value, { execute: cachedExecute, ingest: h.ingest });

    const firstResult = await run(first);
    const secondResult = await run(second);

    expect(h.recordedExecute).toHaveBeenCalledOnce();
    expect(h.acquired).toHaveLength(1);
    expect(h.sessions).toHaveLength(1);
    expect(h.sessions[0]?.dispose).toHaveBeenCalledOnce();
    expect(store.metrics('eslint')).toEqual({ hits: 1, misses: 1, evictions: 0 });
    expect(h.ingest).toHaveBeenCalledTimes(2);
    expect(h.ingested.map(({ input }) => input.binding)).toEqual([first.binding, second.binding]);
    expect(h.ingested.map(({ input }) => input.toolPack?.snapshot)).toEqual([
      first.snapshot,
      second.snapshot,
    ]);
    expect(h.ingested.map(({ normalized }) => normalized.results[0]?.change)).toEqual([
      'changed_file',
      'changed_line',
    ]);
    expect(firstResult.receipt.snapshot).toEqual(first.snapshot);
    expect(secondResult.receipt.snapshot).toEqual(second.snapshot);
    expect(h.acquired[0]?.snapshot).toMatchObject({
      reviewRunId: first.snapshot.reviewRunId,
      headSha: first.snapshot.headSha,
      snapshotId: first.snapshot.snapshotId,
      contentHash: first.snapshot.contentHash,
    });

    const cold = harness();
    await runToolPackReport(second, { execute: cold.recordedExecute, ingest: cold.ingest });
    expect(cold.acquired).toHaveLength(1);
    expect(cold.sessions[0]?.dispose).toHaveBeenCalledOnce();
    expect(cold.ingested[0]?.input.binding).toEqual(h.ingested[1]?.input.binding);
    expect(cold.ingested[0]?.input.toolPack).toEqual(h.ingested[1]?.input.toolPack);
    expect(cold.ingested[0]?.input.report).toEqual(h.ingested[1]?.input.report);
    expect(cold.ingested[0]?.normalized).toEqual(h.ingested[1]?.normalized);

    const changedBlob = request({
      runId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
      headSha: 'e'.repeat(40),
      snapshotId: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
      artifactId: 'dddddddd-dddd-dddd-dddd-dddddddddddd',
      contentHash: 'e'.repeat(64),
      changedLine: 8,
    });
    const secondTenant = request({
      tenantId: tenantB,
      runId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
      headSha: 'f'.repeat(40),
      snapshotId: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
      artifactId: 'dddddddd-dddd-dddd-dddd-dddddddddddd',
      changedLine: 8,
    });
    await run(changedBlob);
    await run(secondTenant);
    expect(h.recordedExecute).toHaveBeenCalledTimes(3);
    expect(h.acquired).toHaveLength(3);
    expect(h.sessions).toHaveLength(3);
    for (const session of h.sessions) expect(session.dispose).toHaveBeenCalledOnce();
    expect(store.metrics('eslint')).toEqual({ hits: 1, misses: 3, evictions: 0 });
    expect(h.ingested[2]?.input.toolPack?.snapshot).toEqual(changedBlob.snapshot);
    expect(h.ingested[3]?.input.toolPack?.snapshot).toEqual(secondTenant.snapshot);
    expect(h.acquired[1]?.snapshot.contentHash).toBe(changedBlob.snapshot.contentHash);
    expect(h.acquired[2]?.snapshot.tenantId).toBe(tenantB);
  });
});
