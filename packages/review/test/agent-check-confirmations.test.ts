import { describe, expect, it } from 'vitest';
import { createPerAgentChecks, type PerAgentCheckCreateRequest } from '../src/per-agent-check.js';
import type { CheckRunRecord } from '../src/check-run.js';

const base = {
  enabled: true,
  runId: 'run-1',
  headSha: 'a'.repeat(40),
  dashboardOrigin: 'https://app.example.test',
  specialists: [
    { agentId: 'first', status: 'completed' as const },
    { agentId: 'second', status: 'completed' as const },
  ],
};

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

describe('per-agent check confirmation integrity', () => {
  it('snapshots a writer that recycles one mutable response object', async () => {
    const shared = {} as CheckRunRecord;
    let id = 0;
    const creation = createPerAgentChecks(
      {
        async create(request) {
          Object.assign(shared, response(request, ++id));
          return shared;
        },
      },
      base,
    );

    const created = await creation.create();

    expect(created.map(({ agentId, check }) => [agentId, check.id, check.externalId])).toEqual([
      ['first', 1, 'run:run-1:agent:first'],
      ['second', 2, 'run:run-1:agent:second'],
    ]);
    expect(creation.created).toEqual(created);
  });

  it('marks a repeated confirmed numeric ID uncertain and preserves earlier confirmations', async () => {
    let calls = 0;
    const creation = createPerAgentChecks(
      {
        async create(request) {
          calls += 1;
          return response(request, 41);
        },
      },
      base,
    );

    await expect(creation.create()).rejects.toThrow('per-agent check response');
    expect(creation.created.map(({ agentId, check }) => [agentId, check.id])).toEqual([
      ['first', 41],
    ]);
    expect(creation.uncertainAgentId).toBe('second');
    expect(calls).toBe(2);
  });

  it('prevents mutation through the created getter records', async () => {
    const creation = createPerAgentChecks(
      {
        async create(request) {
          return response(request, 7);
        },
      },
      { ...base, specialists: [base.specialists[0]!] },
    );
    await creation.create();

    const exposed = creation.created[0]!;
    expect(() => {
      (exposed.check as { id: number }).id = 99;
    }).toThrow();
    expect(() => {
      (exposed as { agentId: string }).agentId = 'changed';
    }).toThrow();
    expect(creation.created[0]).toMatchObject({ agentId: 'first', check: { id: 7 } });
  });

  it('retains a clean multi-agent run and leaves skipped agents out', async () => {
    const calls: string[] = [];
    const creation = createPerAgentChecks(
      {
        async create(request) {
          calls.push(request.external_id);
          return response(request, calls.length);
        },
      },
      {
        ...base,
        specialists: [...base.specialists, { agentId: 'skipped', status: 'skipped' as const }],
      },
    );

    expect((await creation.create()).map(({ agentId }) => agentId)).toEqual(['first', 'second']);
    expect(calls).toEqual(['run:run-1:agent:first', 'run:run-1:agent:second']);
    expect(creation.uncertainAgentId).toBeUndefined();
  });
});
