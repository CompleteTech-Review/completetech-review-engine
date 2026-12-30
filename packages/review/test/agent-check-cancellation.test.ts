import { describe, expect, it } from 'vitest';
import { createPerAgentChecks, type PerAgentCheckCreateRequest } from '../src/per-agent-check.js';
import type { CheckRunRecord } from '../src/check-run.js';

const headSha = 'a'.repeat(40);
const specialists = [
  { agentId: 'first', status: 'completed' as const },
  { agentId: 'skipped', status: 'skipped' as const },
  { agentId: 'second', status: 'completed' as const },
];

function response(request: PerAgentCheckCreateRequest, id: number): CheckRunRecord {
  return {
    id,
    name: request.name,
    headSha: request.head_sha,
    externalId: request.external_id,
    status: 'queued',
    conclusion: null,
    detailsUrl: request.details_url,
  };
}

function options() {
  return {
    enabled: true,
    runId: 'run-1',
    headSha,
    dashboardOrigin: 'https://app.example.test',
    specialists,
  };
}

describe('per-agent check cancellation', () => {
  it('does not call the writer or invent uncertainty when already cancelled', async () => {
    const calls: string[] = [];
    const controller = new AbortController();
    const reason = new Error('cancelled before creation');
    controller.abort(reason);
    const creation = createPerAgentChecks(
      {
        async create(request) {
          calls.push(request.external_id);
          return response(request, calls.length);
        },
      },
      options(),
    );

    await expect(creation.create(controller.signal)).rejects.toBe(reason);
    expect(calls).toEqual([]);
    expect(creation.created).toEqual([]);
    expect(creation.uncertainAgentId).toBeUndefined();
    await expect(creation.create(controller.signal)).rejects.toThrow('creation already attempted');
    expect(calls).toEqual([]);
  });

  it('keeps a confirmed snapshot and skips the next eligible agent after cancellation', async () => {
    const calls: string[] = [];
    const controller = new AbortController();
    const reason = new Error('cancelled between creates');
    const creation = createPerAgentChecks(
      {
        async create(request) {
          calls.push(request.external_id);
          if (calls.length === 1) controller.abort(reason);
          return response(request, calls.length);
        },
      },
      options(),
    );

    await expect(creation.create(controller.signal)).rejects.toBe(reason);
    expect(calls).toEqual(['run:run-1:agent:first']);
    expect(creation.created).toMatchObject([
      { agentId: 'first', check: { id: 1, externalId: 'run:run-1:agent:first' } },
    ]);
    expect(creation.uncertainAgentId).toBeUndefined();
  });

  it('retains uncertainty when the writer rejects after dispatch', async () => {
    const calls: string[] = [];
    const failure = new Error('response lost after dispatch');
    const creation = createPerAgentChecks(
      {
        async create(request) {
          calls.push(request.external_id);
          if (request.external_id.endsWith(':second')) throw failure;
          return response(request, calls.length);
        },
      },
      options(),
    );

    await expect(creation.create()).rejects.toBe(failure);
    expect(calls).toEqual(['run:run-1:agent:first', 'run:run-1:agent:second']);
    expect(creation.created).toMatchObject([
      { agentId: 'first', check: { id: 1, externalId: 'run:run-1:agent:first' } },
    ]);
    expect(creation.uncertainAgentId).toBe('second');
  });
});
