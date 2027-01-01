import { describe, expect, it, vi } from 'vitest';
import { collectPipelineBaseline } from '../src/pipeline-baseline-collection.js';
import type { PipelineRunHistoryPage } from '../src/pipeline-history-pages.js';
import type { PipelineRunHistoryRecord } from '../src/pipeline-run-history.js';
import type { ToolPackPorts } from '../src/tool-pack-runner.js';

const headSha = 'a'.repeat(40);
const scope = { repositoryId: 42, headSha };
const workflowIds = ['.github/workflows/ci.yml', '.github/workflows/release.yml'];
const toolIds = ['actionlint', 'zizmor', 'hadolint'] as const;
const bindingBase = {
  tenantId: '11111111-1111-1111-1111-111111111111',
  reviewRunId: '22222222-2222-2222-2222-222222222222',
  headSha,
};

function setup() {
  const pack = {
    pack: {
      schemaVersion: 1 as const,
      tools: Object.fromEntries(
        toolIds.map((toolId) => [toolId, { version: '1.2.3', normalizer: 'sarif' as const }]),
      ),
    },
    snapshot: {
      ...bindingBase,
      snapshotId: '44444444-4444-4444-4444-444444444444',
      contentHash: 'b'.repeat(64),
    },
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles: [],
    tools: toolIds.map((toolId, index) => ({
      toolId,
      version: '1.2.3',
      configurationRef: 'pinned-config',
      binding: {
        ...bindingBase,
        artifactId:
          `${index + 3}`.repeat(8) +
          '-' +
          `${index + 3}`.repeat(4) +
          '-' +
          `${index + 3}`.repeat(4) +
          '-' +
          `${index + 3}`.repeat(4) +
          '-' +
          `${index + 3}`.repeat(12),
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
            results: [],
          },
        ],
      }),
    ),
  }));
  const ingest = vi.fn<ToolPackPorts['ingest']>(async () => ({}) as never);
  const records: PipelineRunHistoryRecord[] = workflowIds.map((workflowId, index) => ({
    ...scope,
    workflowId,
    runId: 100 + index,
    attempt: 1,
    status: 'completed',
    conclusion: 'success',
  }));
  const request = {
    scope,
    pack,
    workflowIds,
    readPage: vi.fn(async (): Promise<PipelineRunHistoryPage> => ({
      scope,
      records,
      nextCursor: null,
      complete: true,
    })),
  };
  return { request, execute, ingest };
}

describe('collectPipelineBaseline', () => {
  it('collects all three static tool outcomes and complete history separately', async () => {
    const s = setup();
    const result = await collectPipelineBaseline(s.request, s);

    expect(result.tools.map(({ toolId, status }) => [toolId, status])).toEqual(
      toolIds.map((toolId) => [toolId, 'succeeded']),
    );
    expect(result.history.status).toBe('completed');
    expect(result.history.workflows.map(({ workflowId }) => workflowId)).toEqual(workflowIds);
    expect(s.execute).toHaveBeenCalledTimes(3);
  });

  it('rejects a mismatched admitted head before reading history or dispatching tools', async () => {
    const s = setup();
    s.request.pack.snapshot.headSha = 'c'.repeat(40);

    await expect(collectPipelineBaseline(s.request, s)).rejects.toMatchObject({
      reason: 'invalid_scope',
    });
    expect(s.request.readPage).not.toHaveBeenCalled();
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.ingest).not.toHaveBeenCalled();
  });

  it('keeps a failed report alongside valid tool siblings and history', async () => {
    const s = setup();
    s.execute.mockImplementation(async (input) =>
      input.toolId === 'zizmor'
        ? { status: 'failed' }
        : {
            status: 'succeeded',
            report: Buffer.from(
              JSON.stringify({
                version: '2.1.0',
                runs: [
                  { tool: { driver: { name: input.toolId, version: input.version } }, results: [] },
                ],
              }),
            ),
          },
    );

    const result = await collectPipelineBaseline(s.request, s);
    expect(result.tools.map(({ status }) => status)).toEqual(['succeeded', 'failed', 'succeeded']);
    expect(result.tools[1]).toMatchObject({ toolId: 'zizmor', reason: 'execution_failed' });
    expect(result.history.status).toBe('completed');
  });

  it('keeps missing history coverage distinct from successful tool reports', async () => {
    const s = setup();
    s.request.readPage.mockResolvedValue({
      scope,
      records: [],
      nextCursor: null,
      complete: true,
    });

    const result = await collectPipelineBaseline(s.request, s);
    expect(result.tools.every(({ status }) => status === 'succeeded')).toBe(true);
    expect(result.history.status).toBe('missing');
    expect(result.history.truncated).toBe(false);
  });

  it('preserves cancellation as per-tool outcomes', async () => {
    const s = setup();
    const controller = new AbortController();
    controller.abort();

    const result = await collectPipelineBaseline(s.request, s, controller.signal);
    expect(result.tools).toEqual(
      toolIds.map((toolId) => ({
        toolId,
        status: 'failed',
        reason: 'cancelled',
      })),
    );
    expect(result.history.status).toBe('completed');
    expect(s.execute).not.toHaveBeenCalled();
  });
});
