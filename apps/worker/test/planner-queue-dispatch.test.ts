import { describe, expect, it, vi } from 'vitest';
import {
  createQueueOrchestrator,
  type QueueOrchestratorOptions,
} from '../src/queue-orchestrator.js';
import { syntheticPlannerClient } from '../src/planner-queue-dispatch.js';

const tenantId = '00000000-0000-4000-8000-000000000001';
const referenceId = '00000000-0000-4000-8000-000000000002';
const message = { reference: { version: 1 as const, id: referenceId }, receipt: 'fixture' };
const binding = {
  app: 'planner' as const,
  appId: 1,
  installationId: 1,
  repositoryId: 1,
  owner: 'fixture',
  repo: 'fixture',
};
function setup(result: unknown, reason = 'unsupported_app') {
  const queue = {
    delete: vi.fn(async () => {}),
    changeVisibility: vi.fn(async () => {}),
    receive: vi.fn(),
  };
  const planner = { process: vi.fn(async () => result) };
  const consumer = createQueueOrchestrator({
    tenantId,
    topology: { namespace: 'fixture', orchestratorQueue: 'one', agentQueue: 'two' },
    queue,
    store: { resolve: async () => ({ kind: 'unavailable', reason }) },
    admission: {},
    temporal: {},
    planner,
  } as unknown as QueueOrchestratorOptions);
  return { consumer, queue, planner };
}

describe('synthetic planner queue boundary', () => {
  it('acknowledges only an explicit terminal comments-only result', async () => {
    const ok = setup({ ackable: true, plannerWrites: false });
    expect(await ok.consumer.process(message)).toEqual({ kind: 'planner_handled' });
    expect(ok.queue.delete).toHaveBeenCalledOnce();
    expect(ok.planner.process).toHaveBeenCalledWith(referenceId, expect.any(AbortSignal));
    for (const result of [
      undefined,
      { ackable: false, plannerWrites: false },
      { ackable: true, plannerWrites: true },
    ]) {
      const pending = setup(result);
      expect(await pending.consumer.process(message)).toEqual({
        kind: 'unavailable',
        reason: 'unsupported_work',
      });
      expect(pending.queue.delete).not.toHaveBeenCalled();
      expect(pending.queue.changeVisibility).toHaveBeenCalledOnce();
    }
  });
  it('does not claim an acknowledgement when deleting fails', async () => {
    const f = setup({ ackable: true, plannerWrites: false });
    f.queue.delete.mockRejectedValueOnce(new Error('lost acknowledgement'));
    expect(await f.consumer.process(message)).toEqual({
      kind: 'unavailable',
      reason: 'acknowledgement_unknown',
    });
  });
  it('never dispatches unsupported tenants or pending ingress', async () => {
    for (const reason of ['unsupported_tenant', 'not_queued']) {
      const f = setup({ ackable: true, plannerWrites: false }, reason);
      await f.consumer.process(message);
      expect(f.planner.process).not.toHaveBeenCalled();
      expect(f.queue.delete).not.toHaveBeenCalled();
    }
  });
  it('cancels a streaming error response without consuming its body', async () => {
    const cancel = vi.fn();
    const failure = new Response(new ReadableStream<Uint8Array>({ cancel }), { status: 503 });
    const client = syntheticPlannerClient('http://127.0.0.1:3000/', binding);
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(failure);
    try {
      await expect(client.getIssue(1)).rejects.toThrow('Synthetic planner unavailable');
      expect(cancel).toHaveBeenCalledOnce();
    } finally {
      fetch.mockRestore();
      client.close();
    }
  });
  it('rejects non-loopback, credentialed, redirected-path and non-canonical endpoints', () => {
    for (const endpoint of [
      'https://127.0.0.1:3000/',
      'http://localhost:3000/',
      'http://example.com:3000/',
      'http://u:p@127.0.0.1:3000/',
      'http://127.0.0.1:3000/path',
      'http://127.0.0.1:3000/?x=1',
      'http://127.0.0.1:80/',
    ]) {
      expect(() => syntheticPlannerClient(endpoint, binding)).toThrow();
    }
  });
});
