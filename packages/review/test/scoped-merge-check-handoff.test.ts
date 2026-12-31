import { describe, expect, it, vi } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  type CheckRunRecord,
  type CheckRunWriter,
} from '../src/check-run.js';
import { createScopedMergeCheckHandoff } from '../src/scoped-merge-check-handoff.js';

const head = 'b'.repeat(40);
const now = new Date('2026-12-31T12:00:00.000Z');
const input = {
  runId: 'run-1',
  headSha: head,
  expectedAgentIds: ['security', 'style'],
  execution: {
    kind: 'scoped',
    headSha: head,
    completed: [
      { agentId: 'security', headSha: head },
      { agentId: 'style', headSha: head },
    ],
    unfinished: [],
  },
  decision: { runId: 'run-1', headSha: head, issuedAt: now.toISOString() },
  aggregate: {
    name: AGGREGATE_CHECK_NAME,
    head_sha: head,
    status: 'completed',
    conclusion: 'failure',
    output: {
      title: 'Fresh merge review',
      summary: 'New blocking finding',
      text: 'Scoped work found a blocker.',
    },
  },
};

function fixture() {
  let current: CheckRunRecord | undefined;
  const writer: CheckRunWriter = {
    create: vi.fn(
      async (request) =>
        (current = {
          id: 41,
          name: request.name,
          headSha: request.head_sha,
          externalId: request.external_id,
          status: 'queued',
          conclusion: null,
          detailsUrl: request.details_url,
        }),
    ),
    get: vi.fn(async () => current!),
    update: vi.fn(
      async (_id, request) =>
        (current = {
          ...current!,
          status: request.status,
          conclusion: request.status === 'completed' ? request.conclusion : null,
        }),
    ),
  };
  return {
    writer,
    handoff: createScopedMergeCheckHandoff(writer, {
      dashboardOrigin: 'https://app.example.test',
      now: () => now,
    }),
  };
}

describe('scoped merge check handoff', () => {
  it('publishes an independently composed blocking aggregate on the group head with stable dashboard identity', async () => {
    const { writer, handoff } = fixture();
    const record = await handoff(input);
    expect(record).toMatchObject({ headSha: head, status: 'completed', conclusion: 'failure' });
    expect(writer.create).toHaveBeenCalledWith(
      expect.objectContaining({ head_sha: head, external_id: 'run:run-1' }),
      undefined,
    );
    const detailsUrl = 'https://app.example.test/dashboard/runs/run-1';
    expect(writer.create).toHaveBeenCalledWith(
      expect.objectContaining({ details_url: detailsUrl }),
      undefined,
    );
    expect(writer.update).toHaveBeenNthCalledWith(
      1,
      41,
      expect.objectContaining({ status: 'in_progress', details_url: detailsUrl }),
      undefined,
    );
    expect(writer.update).toHaveBeenNthCalledWith(
      2,
      41,
      expect.objectContaining({
        status: 'completed',
        conclusion: 'failure',
        details_url: detailsUrl,
      }),
      undefined,
    );
  });

  it.each([
    [
      'missing specialist',
      {
        ...input,
        execution: {
          ...input.execution,
          completed: [input.execution.completed[0]],
          unfinished: [{ agentId: 'style', reason: 'failed' }],
        },
      },
    ],
    [
      'duplicate specialist',
      {
        ...input,
        execution: {
          ...input.execution,
          completed: [...input.execution.completed, input.execution.completed[0]],
        },
      },
    ],
    [
      'wrong receipt head',
      {
        ...input,
        execution: {
          ...input.execution,
          completed: [
            { ...input.execution.completed[0], headSha: 'a'.repeat(40) },
            input.execution.completed[1],
          ],
        },
      },
    ],
    [
      'stale aggregate',
      { ...input, decision: { ...input.decision, issuedAt: '2026-12-31T11:54:59.000Z' } },
    ],
    ['stale group binding', { ...input, decision: { ...input.decision, headSha: 'a'.repeat(40) } }],
    [
      'bad composed check',
      { ...input, aggregate: { ...input.aggregate, head_sha: 'a'.repeat(40) } },
    ],
  ])('rejects %s before any write', async (_label, value) => {
    const { writer, handoff } = fixture();
    await expect(handoff(value)).rejects.toThrow();
    expect(writer.create).not.toHaveBeenCalled();
    expect(writer.get).not.toHaveBeenCalled();
    expect(writer.update).not.toHaveBeenCalled();
  });

  it('does not write when cancelled before handoff', async () => {
    const { writer, handoff } = fixture();
    const controller = new AbortController();
    controller.abort();
    await expect(handoff(input, controller.signal)).rejects.toThrow();
    expect(writer.create).not.toHaveBeenCalled();
    expect(writer.update).not.toHaveBeenCalled();
  });

  it('does not retry when terminal acknowledgement is lost', async () => {
    const { writer, handoff } = fixture();
    const update = vi.mocked(writer.update).getMockImplementation()!;
    vi.mocked(writer.update).mockImplementation(async (_id, request, signal) => {
      if (request.status === 'completed') throw new Error('acknowledgement lost');
      return update(_id, request, signal);
    });
    await expect(handoff(input)).rejects.toThrow('acknowledgement lost');
    expect(writer.create).toHaveBeenCalledTimes(1);
    expect(writer.update).toHaveBeenCalledTimes(2);
  });
});
