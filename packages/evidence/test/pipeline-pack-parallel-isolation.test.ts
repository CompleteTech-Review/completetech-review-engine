import { describe, expect, it, vi } from 'vitest';
import { runPipelinePackReports, type PipelinePackRequest } from '../src/pipeline-pack.js';
import { normalizeSarif } from '../src/sarif.js';
import type { ToolPackPorts } from '../src/tool-pack-runner.js';

const ids = ['actionlint', 'zizmor', 'hadolint'] as const;
const versions = { actionlint: '1.7.7', zizmor: '1.12.1', hadolint: '2.12.0' } as const;
const snapshotA = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  reviewRunId: '22222222-2222-4222-8222-222222222222',
  headSha: 'a'.repeat(40),
  snapshotId: '44444444-4444-4444-8444-444444444444',
  contentHash: 'b'.repeat(64),
};
const snapshotB = {
  ...snapshotA,
  reviewRunId: '55555555-5555-4555-8555-555555555555',
  headSha: 'c'.repeat(40),
  snapshotId: '66666666-6666-4666-8666-666666666666',
  contentHash: 'd'.repeat(64),
};

function request(run: 'A' | 'B'): PipelinePackRequest {
  const snapshot = run === 'A' ? snapshotA : snapshotB;
  return {
    pack: {
      schemaVersion: 1,
      tools: Object.fromEntries(
        ids.map((toolId) => [toolId, { version: versions[toolId], normalizer: 'sarif' as const }]),
      ),
    },
    snapshot,
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles: [
      {
        path: `${run}/Dockerfile`,
        lines: [{ start: run === 'A' ? 10 : 20, end: run === 'A' ? 12 : 22 }],
      },
    ],
    tools: ids.map((toolId, index) => ({
      toolId,
      version: versions[toolId],
      configurationRef: `config-${run}-${toolId}`,
      binding: {
        tenantId: snapshot.tenantId,
        reviewRunId: snapshot.reviewRunId,
        headSha: snapshot.headSha,
        artifactId: `77777777-7777-4777-8777-${run === 'A' ? '00000000000' : '11111111111'}${index + 1}`,
      },
    })),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((r, j) => {
    resolve = r;
    reject = j;
  });
  return { promise, resolve, reject };
}

type ExecutionResult = Awaited<ReturnType<ToolPackPorts['execute']>>;
type IngestionResult = Awaited<ReturnType<ToolPackPorts['ingest']>>;

function report(toolId: string, version: string, run: 'A' | 'B') {
  return Buffer.from(
    JSON.stringify({
      version: '2.1.0',
      runs: [
        {
          tool: { driver: { name: toolId, version } },
          results: [
            {
              ruleId: `${run}-${toolId}`,
              level: 'warning',
              message: { text: `${run} finding` },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: `${run}/Dockerfile` },
                    region: { startLine: run === 'A' ? 11 : 21 },
                  },
                },
              ],
            },
          ],
        },
      ],
    }),
  );
}

describe('pipeline pack parallel request isolation', () => {
  it('keeps overlapping calls, artifacts, findings, failures and outcome order attached to their request', async () => {
    const requests = { A: request('A'), B: request('B') };
    const executionGates = new Map<string, ReturnType<typeof deferred<ExecutionResult>>>();
    const ingestionGates = new Map<string, ReturnType<typeof deferred<IngestionResult>>>();
    const key = (input: { snapshot: { snapshotId: string }; toolId: string }) =>
      `${input.snapshot.snapshotId}/${input.toolId}`;
    const execute = vi.fn<ToolPackPorts['execute']>((input) => {
      const gate = deferred<ExecutionResult>();
      executionGates.set(key(input), gate);
      return gate.promise;
    });
    const ingest = vi.fn<ToolPackPorts['ingest']>((input) => {
      const gate = deferred<IngestionResult>();
      const snapshotId = input.toolPack!.snapshot.snapshotId;
      ingestionGates.set(`${snapshotId}/${input.provenance.toolName}`, gate);
      return gate.promise;
    });
    const ports = { execute, ingest };

    const pendingA = runPipelinePackReports(requests.A, ports);
    const pendingB = runPipelinePackReports(requests.B, ports);
    expect(execute).toHaveBeenCalledTimes(6);

    // Complete B's tools first, in reverse selection order, then A's in selection order.
    let dispatchedIngestions = 0;
    for (const run of ['B', 'A'] as const) {
      const selected = run === 'B' ? [...ids].reverse() : [...ids];
      for (const toolId of selected) {
        const req = requests[run];
        executionGates.get(`${req.snapshot.snapshotId}/${toolId}`)!.resolve({
          status: 'succeeded',
          report: report(toolId, versions[toolId], run),
        });
        dispatchedIngestions += 1;
        await vi.waitFor(() => expect(ingest).toHaveBeenCalledTimes(dispatchedIngestions));
      }
    }

    expect(
      execute.mock.calls.map(([input]) => [input.snapshot.snapshotId, input.configurationRef]),
    ).toEqual(
      expect.arrayContaining(
        (['A', 'B'] as const).flatMap((run) =>
          ids.map((toolId) => [requests[run].snapshot.snapshotId, `config-${run}-${toolId}`]),
        ),
      ),
    );
    expect(
      ingest.mock.calls.map(([input]) => ({
        artifactId: input.binding.artifactId,
        snapshotId: input.toolPack!.snapshot.snapshotId,
        changedFiles: input.sarif ? undefined : input.report,
        toolId: input.provenance.toolName,
      })),
    ).toHaveLength(6);

    // Finish all ingestion for B, then A. One A tool fails while its B counterpart succeeds.
    const outcomes: Record<'A' | 'B', Awaited<typeof pendingA> | undefined> = {
      A: undefined,
      B: undefined,
    };
    for (const run of ['B', 'A'] as const) {
      for (const toolId of [...ids].reverse()) {
        const req = requests[run];
        const gate = ingestionGates.get(`${req.snapshot.snapshotId}/${toolId}`)!;
        if (run === 'A' && toolId === 'zizmor') gate.reject(new Error('fixture ingestion failure'));
        else
          gate.resolve(
            normalizeSarif(report(toolId, versions[toolId], run), {
              toolName: toolId,
              toolVersion: versions[toolId],
              tier: 0,
            }) as never,
          );
      }
      await vi.waitFor(async () => {
        const result = await (run === 'A' ? pendingA : pendingB);
        expect(result).toHaveLength(3);
      });
      outcomes[run] = await (run === 'A' ? pendingA : pendingB);
    }

    for (const run of ['A', 'B'] as const) {
      const result = outcomes[run]!;
      expect(result.map(({ toolId }) => toolId)).toEqual(ids);
      for (const [index, toolId] of ids.entries()) {
        const selection = requests[run].tools[index]!;
        expect(
          ingest.mock.calls.some(
            ([input]) =>
              input.binding.artifactId === selection.binding.artifactId &&
              input.toolPack?.snapshot.snapshotId === requests[run].snapshot.snapshotId &&
              input.provenance.toolName === toolId,
          ),
        ).toBe(true);
        if (run === 'A' && toolId === 'zizmor') {
          expect(result[index]).toEqual({ toolId, status: 'failed', reason: 'ingestion_failed' });
          continue;
        }
        expect(result[index]).toMatchObject({
          toolId,
          status: 'succeeded',
          receipt: {
            toolId,
            configurationRef: `config-${run}-${toolId}`,
            snapshot: requests[run].snapshot,
          },
          evidence: { results: [{ path: `${run}/Dockerfile`, startLine: run === 'A' ? 11 : 21 }] },
        });
      }
    }
    expect(ingestionGates.size).toBe(6);
  });

  it('isolates an invalid changed-line inventory from a valid concurrent request', async () => {
    const invalid: PipelinePackRequest = {
      ...request('A'),
      changedFiles: [{ path: '../escape', lines: [{ start: 1, end: 1 }] }],
    };
    const valid = request('B');
    const execute = vi.fn<ToolPackPorts['execute']>(async ({ toolId, version }) => ({
      status: 'succeeded',
      report: report(toolId, version, 'B'),
    }));
    const ingest = vi.fn<ToolPackPorts['ingest']>(
      async (input) => normalizeSarif(input.sarif!, input.provenance) as never,
    );

    const [invalidResult, validResult] = await Promise.all([
      runPipelinePackReports(invalid, { execute, ingest }),
      runPipelinePackReports(valid, { execute, ingest }),
    ]);
    expect(invalidResult).toEqual(
      ids.map((toolId) => ({ toolId, status: 'failed', reason: 'invalid' })),
    );
    expect(validResult.map(({ status }) => status)).toEqual(ids.map(() => 'succeeded'));
    expect(execute).toHaveBeenCalledTimes(3);
    expect(
      execute.mock.calls.every(([input]) => input.snapshot.snapshotId === snapshotB.snapshotId),
    ).toBe(true);
    expect(ingest).toHaveBeenCalledTimes(3);
    expect(
      ingest.mock.calls.every(([input]) => input.binding.reviewRunId === snapshotB.reviewRunId),
    ).toBe(true);
  });
});
