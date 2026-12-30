import { describe, expect, it, vi } from 'vitest';
import { createCachedToolPackExecutor } from '../src/cached-pack-executor.js';
import { normalizeToolJson } from '../src/json-normalizer.js';
import {
  runToolPackReport,
  type ToolPackExecution,
  type ToolPackPorts,
  type ToolPackRequest,
} from '../src/tool-pack-runner.js';
import { MemoryToolResultStore } from '../src/tool-result-cache.js';
import type { EvidenceRuntime } from '../src/runtime.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const configDigest = 'a'.repeat(64);
const blobDigest = 'b'.repeat(64);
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

function request(options: {
  runId: string;
  headSha: string;
  snapshotId: string;
  artifactId: string;
  version?: string;
  changedLine: number;
}): ToolPackRequest {
  const version = options.version ?? '1.2.3';
  return {
    pack: {
      schemaVersion: 1,
      tools: { eslint: { version, normalizer: 'eslint-json' } },
    },
    toolId: 'eslint',
    version,
    configurationRef: 'trusted-config-ref',
    snapshot: {
      tenantId,
      reviewRunId: options.runId,
      headSha: options.headSha,
      snapshotId: options.snapshotId,
      contentHash: blobDigest,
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

describe('cached changed-line replay', () => {
  it('reuses pinned ESLint bytes while normalizing current run evidence each time', async () => {
    const store = new MemoryToolResultStore(1024 * 1024);
    const executions: ToolPackExecution[] = [];
    const execute: ToolPackPorts['execute'] = vi.fn(async (input) => {
      executions.push(input);
      return { status: 'succeeded' as const, report };
    });
    const cachedExecute = createCachedToolPackExecutor({
      store,
      resolveDigests: (input) => ({
        configDigest,
        blobDigest: input.snapshot.contentHash,
      }),
      execute,
    });
    const ingested: Array<{
      input: IngestInput;
      normalized: ReturnType<typeof normalizeToolJson>;
    }> = [];
    const ingest = vi.fn(async (input: IngestInput) => {
      const toolReport = input.report;
      if (!toolReport || toolReport.kind !== 'tool-json')
        throw new Error('expected tool JSON report');
      const normalized = normalizeToolJson(
        toolReport.bytes,
        input.provenance,
        toolReport.changedFiles,
        toolReport.options,
      );
      ingested.push({ input, normalized });
      return { format: 'eslint-json' } as never;
    });
    const run = (value: ToolPackRequest) =>
      runToolPackReport(value, { execute: cachedExecute, ingest });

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

    const firstResult = await run(first);
    const secondResult = await run(second);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(ingest).toHaveBeenCalledTimes(2);
    expect(ingested.map(({ normalized }) => normalized.results[0]?.change)).toEqual([
      'changed_file',
      'changed_line',
    ]);
    expect(ingested.map(({ input }) => input.binding)).toEqual([first.binding, second.binding]);
    expect(firstResult.receipt).toMatchObject({ version: '1.2.3', snapshot: first.snapshot });
    expect(secondResult.receipt).toMatchObject({ version: '1.2.3', snapshot: second.snapshot });
    expect(ingested.map(({ input }) => input.toolPack)).toEqual([
      firstResult.receipt,
      secondResult.receipt,
    ]);
    expect(ingested.map(({ input }) => input.provenance)).toEqual([
      { toolName: 'eslint', toolVersion: '1.2.3', tier: 0 },
      { toolName: 'eslint', toolVersion: '1.2.3', tier: 0 },
    ]);
    expect(executions[0]).toMatchObject({
      toolId: 'eslint',
      version: '1.2.3',
      configurationRef: 'trusted-config-ref',
      snapshot: first.snapshot,
    });

    const changedPin = request({
      runId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      headSha: 'e'.repeat(40),
      snapshotId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
      artifactId: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
      version: '1.2.4',
      changedLine: 8,
    });
    await run(changedPin);

    expect(execute).toHaveBeenCalledTimes(2);
    expect(executions[1]).toMatchObject({ version: '1.2.4', snapshot: changedPin.snapshot });
    expect(ingested[2]?.input.provenance).toEqual({
      toolName: 'eslint',
      toolVersion: '1.2.4',
      tier: 0,
    });
    expect(store.metrics('eslint')).toEqual({ hits: 1, misses: 2, evictions: 0 });
  });
});
