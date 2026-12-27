import { describe, expect, it, vi } from 'vitest';
import { runPipelinePackReports } from '../src/pipeline-pack.js';
import { normalizeSarif } from '../src/sarif.js';
import { EvidenceRuntimeError } from '../src/runtime.js';
import type { ToolPackPorts } from '../src/tool-pack-runner.js';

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
const ids = ['actionlint', 'zizmor', 'hadolint'] as const;
function setup() {
  const request = {
    pack: {
      schemaVersion: 1 as const,
      tools: Object.fromEntries(
        ids.map((id) => [id, { version: '1.2.3', normalizer: 'sarif' as const }]),
      ),
    },
    snapshot: { ...snapshot },
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles: [],
    tools: ids.map((toolId, i) => ({
      toolId,
      version: '1.2.3',
      configurationRef: 'config',
      binding: {
        ...binding,
        artifactId:
          `${i + 3}`.repeat(8) +
          '-' +
          `${i + 3}`.repeat(4) +
          '-' +
          `${i + 3}`.repeat(4) +
          '-' +
          `${i + 3}`.repeat(4) +
          '-' +
          `${i + 3}`.repeat(12),
      },
    })),
  };
  const execute = vi.fn<ToolPackPorts['execute']>(async (input) => ({
    status: 'succeeded',
    report: Buffer.from(
      JSON.stringify({
        version: '2.1.0',
        runs: [
          {
            tool: { driver: { name: input.toolId, version: input.version } },
            results: [
              {
                ruleId: 'test',
                level: 'warning',
                message: { text: 'finding' },
                locations: [
                  {
                    physicalLocation: {
                      artifactLocation: { uri: 'Dockerfile' },
                      region: { startLine: 1 },
                    },
                  },
                ],
              },
            ],
          },
        ],
      }),
    ),
  }));
  const ingest = vi.fn<ToolPackPorts['ingest']>(
    async (input) => normalizeSarif(input.sarif!, input.provenance) as never,
  );
  return { request, execute, ingest };
}
describe('PipelineGuard offline reports', () => {
  it('returns receipts and static tool evidence for each declared tool', async () => {
    const s = setup();
    const results = await runPipelinePackReports(s.request, s);
    expect(results).toHaveLength(3);
    results.forEach((result, i) =>
      expect(result).toMatchObject({
        toolId: ids[i],
        status: 'succeeded',
        receipt: { toolId: ids[i], version: '1.2.3', snapshot },
        evidence: {
          source: 'static_tool',
          evidenceLevel: 'static_tool',
          tier: 0,
          results: [{ path: 'Dockerfile' }],
        },
      }),
    );
  });
  it('rejects unknown and duplicate selections before side effects', async () => {
    const s = setup();
    for (const tools of [
      [{ ...s.request.tools[0]!, toolId: 'other' }],
      [s.request.tools[0]!, s.request.tools[0]!],
      [],
    ]) {
      await expect(runPipelinePackReports({ ...s.request, tools }, s)).rejects.toThrow();
    }
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.ingest).not.toHaveBeenCalled();
  });
  it('rejects sparse selections before either port runs', async () => {
    const s = setup();
    delete s.request.tools[1];
    await expect(runPipelinePackReports(s.request, s)).rejects.toMatchObject({ reason: 'invalid' });
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.ingest).not.toHaveBeenCalled();
  });
  it('reports invalid changed lines for every tool before dispatch', async () => {
    const s = setup();
    for (const changedFiles of [
      [{ path: './Dockerfile', lines: [] }],
      [{ path: 'Dockerfile', lines: [{ start: 2, end: 1 }] }],
    ]) {
      const results = await runPipelinePackReports({ ...s.request, changedFiles }, s);
      expect(results).toEqual(
        ids.map((toolId) => ({ toolId, status: 'failed', reason: 'invalid' })),
      );
    }
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.ingest).not.toHaveBeenCalled();
  });
  it('reports runtime cancellation during ingestion', async () => {
    const s = setup();
    const controller = new AbortController();
    s.ingest.mockImplementation(async () => {
      controller.abort();
      throw new EvidenceRuntimeError('cancelled');
    });
    const results = await runPipelinePackReports(s.request, s, controller.signal);
    expect(results).toEqual(
      ids.map((toolId) => ({ toolId, status: 'failed', reason: 'cancelled' })),
    );
    expect(s.ingest).toHaveBeenCalled();
  });
  it('keeps missing declarations, mismatched versions and failed execution visible', async () => {
    const s = setup();
    delete s.request.pack.tools.zizmor;
    s.request.tools[0]!.version = '9.9.9';
    s.execute.mockResolvedValue({ status: 'failed' });
    const results = await runPipelinePackReports(s.request, s);
    expect(results).toMatchObject([
      { status: 'failed', reason: 'invalid' },
      { status: 'failed', reason: 'invalid' },
      { status: 'failed', reason: 'execution_failed' },
    ]);
    expect(s.execute).toHaveBeenCalledTimes(1);
    expect(s.ingest).not.toHaveBeenCalled();
  });
  it('preserves sibling successes when a report is missing or has a wrong SARIF version', async () => {
    const s = setup();
    const original = s.execute.getMockImplementation()!;
    s.execute.mockImplementation(async (input, signal) =>
      input.toolId === 'actionlint'
        ? { status: 'succeeded', report: new Uint8Array() }
        : input.toolId === 'zizmor'
          ? {
              status: 'succeeded',
              report: Buffer.from(
                JSON.stringify({
                  version: '2.1.0',
                  runs: [{ tool: { driver: { name: 'zizmor', version: '9.9.9' } }, results: [] }],
                }),
              ),
            }
          : original(input, signal),
    );
    const results = await runPipelinePackReports(s.request, s);
    expect(results).toMatchObject([
      { status: 'failed', reason: 'invalid_report' },
      { status: 'failed', reason: 'ingestion_failed' },
      { status: 'succeeded', receipt: { toolId: 'hadolint' } },
    ]);
  });
  it('freezes the snapshot and selection before concurrent calls yield', async () => {
    const s = setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const original = s.execute.getMockImplementation()!;
    s.execute.mockImplementation(async (input, signal) => {
      await gate;
      return original(input, signal);
    });
    const pending = runPipelinePackReports(s.request, s);
    s.request.snapshot.headSha = 'c'.repeat(40);
    s.request.tools[1]!.version = '9.9.9';
    s.request.pack.tools.hadolint!.version = '9.9.9';
    release();
    const results = await pending;
    expect(results.every((r) => r.status === 'succeeded')).toBe(true);
    expect(s.execute.mock.calls.map(([input]) => input.snapshot.headSha)).toEqual(
      ids.map(() => snapshot.headSha),
    );
  });
});
