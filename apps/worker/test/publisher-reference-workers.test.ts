import { afterEach, describe, expect, it, vi } from 'vitest';

const doubles = vi.hoisted(() => ({
  proxies: [] as Array<{ taskQueue: string }>,
  review: { reviewId: 'review-1', headSha: 'a'.repeat(40), status: 'completed' as string },
  reviewFails: false,
  publishFails: false,
}));
vi.mock('@temporalio/workflow', () => ({
  ApplicationFailure: { nonRetryable: (message: string) => new Error(message) },
  proxyActivities: (options: { taskQueue: string }) => {
    doubles.proxies.push(options);
    return options.taskQueue === 'agents'
      ? {
          completePublisherReferenceReview: async () => {
            if (doubles.reviewFails) throw new Error('agent failed');
            return doubles.review;
          },
        }
      : {
          publishPublisherReference: async () => {
            if (doubles.publishFails) throw new Error('publisher failed');
            return { published: true as const };
          },
        };
  },
}));

import { publisherReferenceWorkflow } from '../src/publisher-reference-workflow.js';
import {
  runPublisherReferenceWorkers,
  validatePublisherReferenceTopology,
  type PublisherReferenceWorkerPorts,
} from '../src/publisher-reference-workers.js';

const input = {
  persistedRunId: '11111111-1111-4111-8111-111111111111',
  repository: 'fictional/widgets',
  pullRequestNumber: 7,
  headSha: 'a'.repeat(40),
  agentTaskQueue: 'agents',
  publisherTaskQueue: 'publishers',
};
const review = { reviewId: 'review-1', headSha: input.headSha, status: 'completed' as const };

afterEach(() => {
  doubles.proxies.length = 0;
  doubles.review = { reviewId: 'review-1', headSha: input.headSha, status: 'completed' };
  doubles.reviewFails = false;
  doubles.publishFails = false;
  vi.restoreAllMocks();
});

describe('publisher reference rehearsal', () => {
  it('registers workflow, review and publisher on three distinct queues', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const closed = vi.fn();
    const create = vi.fn(async (options: Record<string, unknown>) => {
      calls.push(options);
      return { run: async () => {}, getState: () => 'RUNNING', shutdown: vi.fn() };
    });
    const ports = {
      connect: async () => ({ close: closed }),
      create,
    } as unknown as PublisherReferenceWorkerPorts;
    await runPublisherReferenceWorkers(
      'local',
      {
        namespace: 'default',
        orchestratorQueue: 'orchestrator',
        agentQueue: 'agents',
        publisherQueue: 'publishers',
      },
      { complete: async () => review },
      { read: async () => ({}) },
      { publish: () => ({}) } as never,
      ports,
    );
    for (const call of calls) expect(call['namespace']).toBe('default');
    expect(calls.map((call) => call['taskQueue'])).toEqual([
      'orchestrator',
      'agents',
      'publishers',
    ]);
    expect(calls[0]).toHaveProperty('workflowsPath');
    expect(Object.keys(calls[1]?.['activities'] as object)).toEqual([
      'completePublisherReferenceReview',
    ]);
    expect(Object.keys(calls[2]?.['activities'] as object)).toEqual(['publishPublisherReference']);
    expect(closed).toHaveBeenCalledOnce();
  });

  it('rejects duplicate queues before opening a connection', async () => {
    const connect = vi.fn();
    expect(() =>
      validatePublisherReferenceTopology({
        namespace: 'default',
        orchestratorQueue: 'same',
        agentQueue: 'same',
        publisherQueue: 'publishers',
      }),
    ).toThrow('Invalid publisher rehearsal topology');
    await expect(
      runPublisherReferenceWorkers(
        'local',
        {
          namespace: 'default',
          orchestratorQueue: 'same',
          agentQueue: 'same',
          publisherQueue: 'publishers',
        },
        { complete: async () => review },
        { read: async () => ({}) },
        { publish: () => ({}) } as never,
        { connect } as unknown as PublisherReferenceWorkerPorts,
      ),
    ).rejects.toThrow();
    expect(connect).not.toHaveBeenCalled();
  });

  it('closes a connection and started workers after partial startup failure', async () => {
    const close = vi.fn();
    const shutdown = vi.fn();
    let attempts = 0;
    const ports = {
      connect: async () => ({ close }),
      create: async () => {
        attempts += 1;
        if (attempts === 2) throw new Error('agent worker failed to start');
        return { run: async () => {}, getState: () => 'RUNNING', shutdown };
      },
    } as unknown as PublisherReferenceWorkerPorts;
    await expect(
      runPublisherReferenceWorkers(
        'local',
        {
          namespace: 'default',
          orchestratorQueue: 'orchestrator',
          agentQueue: 'agents',
          publisherQueue: 'publishers',
        },
        { complete: async () => review },
        { read: async () => ({}) },
        { publish: () => ({}) } as never,
        ports,
      ),
    ).rejects.toThrow();
    expect(shutdown).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  it('schedules publication only after a completed review matching the requested head', async () => {
    const calls: string[] = [];
    const result = await publisherReferenceWorkflow(input);
    expect(result.publication).toBe('published');
    expect(doubles.proxies.map((proxy) => proxy.taskQueue)).toEqual(['agents', 'publishers']);
    calls.push(...doubles.proxies.map((proxy) => proxy.taskQueue));
    expect(calls).toEqual(['agents', 'publishers']);
  });

  it('rejects oversized workflow history input before scheduling activities', async () => {
    await expect(
      publisherReferenceWorkflow({ ...input, unexpectedPayload: 'review body' } as typeof input),
    ).rejects.toThrow();
    expect(doubles.proxies).toHaveLength(0);
  });

  it('skips a failed agent or wrong head and reports publisher failure separately', async () => {
    doubles.reviewFails = true;
    await expect(publisherReferenceWorkflow(input)).rejects.toThrow('agent failed');
    expect(doubles.proxies.map((proxy) => proxy.taskQueue)).toEqual(['agents']);
    doubles.proxies.length = 0;
    doubles.reviewFails = false;
    doubles.review = { reviewId: 'review-1', headSha: input.headSha, status: 'failed' };
    const failedAgent = await publisherReferenceWorkflow(input);
    expect(failedAgent.publication).toBe('skipped_review_incomplete');
    expect(doubles.proxies.map((proxy) => proxy.taskQueue)).toEqual(['agents']);
    doubles.proxies.length = 0;
    doubles.review = { reviewId: 'review-1', headSha: 'b'.repeat(40), status: 'completed' };
    expect((await publisherReferenceWorkflow(input)).publication).toBe('skipped_review_incomplete');
    expect(doubles.proxies.map((proxy) => proxy.taskQueue)).toEqual(['agents']);
    doubles.proxies.length = 0;
    doubles.review = review;
    doubles.publishFails = true;
    expect((await publisherReferenceWorkflow(input)).publication).toBe('failed');
    expect(doubles.proxies.map((proxy) => proxy.taskQueue)).toEqual(['agents', 'publishers']);
  });
});
