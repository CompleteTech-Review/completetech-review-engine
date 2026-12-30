import { describe, expect, it, vi } from 'vitest';
import type { ChangedFile } from '../src/changed-lines.js';
import { NormalizationError, type TrustedToolProvenance } from '../src/sarif.js';
import {
  runToolPackReport,
  ToolPackRunnerError,
  type ToolPackRequest,
} from '../src/tool-pack-runner.js';
import { normalizeRuffChangeEvidence } from '../src/ruff-change-evidence.js';
import type { EvidenceRuntime } from '../src/runtime.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const version = '0.11.4';
const report = Buffer.from(
  JSON.stringify({
    version: '2.1.0',
    runs: [
      {
        tool: { driver: { name: 'ruff', version } },
        results: [
          {
            ruleId: 'C901',
            level: 'warning',
            message: { text: 'Function is too complex' },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: 'src/service.py' },
                  region: { startLine: 10, endLine: 20 },
                },
              },
            ],
          },
        ],
      },
    ],
  }),
);

type IngestInput = Parameters<EvidenceRuntime['ingest']>[0];
type IngestResult = Awaited<ReturnType<EvidenceRuntime['ingest']>>;

function request(options: {
  runId: string;
  headSha: string;
  snapshotId: string;
  artifactId: string;
  changedLine: number;
  version?: string;
}): ToolPackRequest {
  const selectedVersion = options.version ?? version;
  return {
    pack: {
      schemaVersion: 1,
      tools: { ruff: { version: selectedVersion, normalizer: 'sarif' } },
    },
    toolId: 'ruff',
    version: selectedVersion,
    configurationRef: 'ruff-config-v1',
    snapshot: {
      tenantId,
      reviewRunId: options.runId,
      headSha: options.headSha,
      snapshotId: options.snapshotId,
      contentHash: 'b'.repeat(64),
    },
    binding: {
      tenantId,
      reviewRunId: options.runId,
      artifactId: options.artifactId,
      headSha: options.headSha,
    },
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles: [
      { path: 'src/service.py', lines: [{ start: options.changedLine, end: options.changedLine }] },
    ],
  };
}

describe('Ruff tool-pack replay', () => {
  it('normalizes handed-off report bytes against each head’s trusted changed lines', async () => {
    const first = request({
      runId: '22222222-2222-2222-2222-222222222222',
      headSha: 'c'.repeat(40),
      snapshotId: '44444444-4444-4444-4444-444444444444',
      artifactId: '33333333-3333-3333-3333-333333333333',
      changedLine: 15,
    });
    const second = request({
      runId: '77777777-7777-7777-7777-777777777777',
      headSha: 'd'.repeat(40),
      snapshotId: '88888888-8888-8888-8888-888888888888',
      artifactId: '99999999-9999-9999-9999-999999999999',
      changedLine: 25,
    });
    const executions: unknown[] = [];
    const execute = vi.fn(async (input) => {
      executions.push(input);
      return { status: 'succeeded' as const, report };
    });
    const ingested: Array<{
      input: IngestInput;
      normalized: ReturnType<typeof normalizeRuffChangeEvidence>;
    }> = [];
    const changedLines = new Map<string, readonly ChangedFile[]>([
      [first.binding.reviewRunId, first.changedFiles],
      [second.binding.reviewRunId, second.changedFiles],
    ]);
    const ingest = vi.fn(async (input: IngestInput) => {
      if (!('sarif' in input) || !input.sarif) throw new Error('expected SARIF ingestion payload');
      const trustedProvenance: TrustedToolProvenance = input.provenance;
      const normalized = normalizeRuffChangeEvidence(
        input.sarif,
        trustedProvenance,
        changedLines.get(input.binding.reviewRunId) ?? [],
      );
      ingested.push({ input, normalized });
      return {} as IngestResult;
    });

    const firstResult = await runToolPackReport(first, { execute, ingest });
    const secondResult = await runToolPackReport(second, { execute, ingest });

    expect(execute).toHaveBeenCalledTimes(2);
    expect(ingest).toHaveBeenCalledTimes(2);
    expect(ingested.map(({ input }) => Buffer.from(input.sarif as Uint8Array))).toEqual([
      report,
      report,
    ]);
    expect(firstResult.receipt).toMatchObject({
      toolId: 'ruff',
      version,
      normalizer: 'sarif',
      configurationRef: 'ruff-config-v1',
      snapshot: first.snapshot,
    });
    expect(secondResult.receipt).toMatchObject({ snapshot: second.snapshot });
    expect(ingested.map(({ input }) => input.binding)).toEqual([first.binding, second.binding]);
    expect(ingested.map(({ input }) => input.toolPack)).toEqual([
      firstResult.receipt,
      secondResult.receipt,
    ]);
    expect(ingested.map(({ input }) => input.provenance)).toEqual([
      { toolName: 'ruff', toolVersion: version, tier: 0 },
      { toolName: 'ruff', toolVersion: version, tier: 0 },
    ]);
    expect(
      ingested.map(({ normalized }) => ({
        source: normalized.source,
        evidenceLevel: normalized.evidenceLevel,
        tier: normalized.tier,
        tool: normalized.tool,
        observation: normalized.observations[0],
      })),
    ).toEqual([
      {
        source: 'static_tool',
        evidenceLevel: 'static_tool',
        tier: 0,
        tool: { name: 'ruff', version },
        observation: expect.objectContaining({
          startLine: 10,
          endLine: 20,
          changeMatch: 'changed_line',
          overlapsChangedLines: true,
        }),
      },
      {
        source: 'static_tool',
        evidenceLevel: 'static_tool',
        tier: 0,
        tool: { name: 'ruff', version },
        observation: expect.objectContaining({
          startLine: 10,
          endLine: 20,
          changeMatch: 'changed_file',
          overlapsChangedLines: false,
        }),
      },
    ]);
    expect(ingested.map(({ input }) => input.binding.headSha)).toEqual([
      first.snapshot.headSha,
      second.snapshot.headSha,
    ]);
    expect(executions).toEqual([
      expect.objectContaining({ toolId: 'ruff', version, snapshot: first.snapshot }),
      expect.objectContaining({ toolId: 'ruff', version, snapshot: second.snapshot }),
    ]);
  });

  it('rejects a declaration version mismatch before execution', async () => {
    const base = request({
      runId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      headSha: 'e'.repeat(40),
      snapshotId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
      artifactId: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
      changedLine: 15,
    });
    const execute = vi.fn(async () => ({ status: 'succeeded' as const, report }));
    const ingest = vi.fn(async () => ({}) as IngestResult);

    await expect(
      runToolPackReport({ ...base, version: '0.11.5' }, { execute, ingest }),
    ).rejects.toBeInstanceOf(ToolPackRunnerError);

    expect(execute).not.toHaveBeenCalled();
    expect(ingest).not.toHaveBeenCalled();
  });

  it('does not return successful evidence when SARIF normalization rejects executor bytes', async () => {
    const value = request({
      runId: 'dddddddd-dddd-dddd-dddd-dddddddddddd',
      headSha: 'f'.repeat(40),
      snapshotId: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee',
      artifactId: 'ffffffff-ffff-ffff-ffff-ffffffffffff',
      changedLine: 15,
    });
    const invalidReport = Buffer.from('{"version":"2.1.0","runs":[]}');
    const execute = vi.fn(async () => ({ status: 'succeeded' as const, report: invalidReport }));
    const ingest = vi.fn(async (input: IngestInput) => {
      if (!('sarif' in input) || !input.sarif) throw new Error('expected SARIF ingestion payload');
      normalizeRuffChangeEvidence(input.sarif, input.provenance, value.changedFiles);
      return {} as IngestResult;
    });

    await expect(runToolPackReport(value, { execute, ingest })).rejects.toBeInstanceOf(
      NormalizationError,
    );
    expect(execute).toHaveBeenCalledOnce();
    expect(ingest).toHaveBeenCalledOnce();
  });
});
