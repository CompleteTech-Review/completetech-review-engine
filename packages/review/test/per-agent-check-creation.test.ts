import { describe, expect, it } from 'vitest';
import { createPerAgentChecks, type PerAgentCheckCreateRequest } from '../src/per-agent-check.js';

const headSha = 'a'.repeat(40);
const base = {
  runId: 'run-1',
  headSha,
  dashboardOrigin: 'https://app.example.test',
  specialists: [
    { agentId: 'done', status: 'completed' as const },
    { agentId: 'skip', status: 'skipped' as const },
    { agentId: 'missing', status: 'missing' as const },
    { agentId: 'failed', status: 'failed' as const },
  ],
};
function fake() {
  const calls: PerAgentCheckCreateRequest[] = [];
  return {
    calls,
    writer: {
      async create(request: PerAgentCheckCreateRequest) {
        calls.push(request);
        return {
          id: calls.length,
          name: request.name,
          headSha: request.head_sha,
          externalId: request.external_id,
          status: 'queued' as const,
          conclusion: null,
          detailsUrl: request.details_url,
        };
      },
    },
  };
}
describe('per-agent check creation', () => {
  it('defaults off and sends nothing when explicitly disabled', async () => {
    const f = fake();
    expect(await createPerAgentChecks(f.writer, base).create()).toEqual([]);
    expect(await createPerAgentChecks(f.writer, { ...base, enabled: false }).create()).toEqual([]);
    expect(f.calls).toEqual([]);
  });
  it('creates only completed agents when enabled, never skipped agents', async () => {
    const f = fake();
    const records = await createPerAgentChecks(f.writer, { ...base, enabled: true }).create();
    expect(records).toMatchObject([{ agentId: 'done', check: { id: 1 } }]);
    expect(f.calls).toEqual([
      {
        name: 'CompleteTech Review / done',
        head_sha: headSha,
        status: 'queued',
        external_id: 'run:run-1:agent:done',
        details_url: 'https://app.example.test/dashboard/runs/run-1',
      },
    ]);
  });
  it('rejects invalid and duplicate identities before writes', () => {
    const f = fake();
    for (const specialists of [
      [{ agentId: 'bad/name', status: 'completed' as const }],
      [base.specialists[0]!, base.specialists[0]!],
    ]) {
      expect(() =>
        createPerAgentChecks(f.writer, { ...base, enabled: true, specialists }),
      ).toThrow();
    }
    expect(f.calls).toEqual([]);
  });
  it('refuses concurrent and repeated creation', async () => {
    const f = fake();
    let release!: () => void;
    const writer = {
      async create(request: PerAgentCheckCreateRequest) {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return f.writer.create(request);
      },
    };
    const creation = createPerAgentChecks(writer, { ...base, enabled: true });
    const first = creation.create();
    await expect(creation.create()).rejects.toThrow();
    release();
    await first;
    await expect(creation.create()).rejects.toThrow();
    expect(f.calls).toHaveLength(1);
  });
  it('stops after uncertain failure and retains confirmed records', async () => {
    const f = fake();
    const creation = createPerAgentChecks(
      {
        async create(request) {
          if (request.name.endsWith('second')) throw new Error('lost response');
          return f.writer.create(request);
        },
      },
      {
        ...base,
        enabled: true,
        specialists: [
          base.specialists[0]!,
          { agentId: 'second', status: 'completed' },
          { agentId: 'third', status: 'completed' },
        ],
      },
    );
    await expect(creation.create()).rejects.toThrow('lost response');
    expect(creation.created).toMatchObject([{ agentId: 'done', check: { id: 1 } }]);
    expect(creation.uncertainAgentId).toBe('second');
    await expect(creation.create()).rejects.toThrow();
    expect(f.calls).toHaveLength(1);
  });
  it('treats a mismatched response as uncertain', async () => {
    const f = fake();
    const creation = createPerAgentChecks(
      {
        async create(request) {
          return { ...(await f.writer.create(request)), headSha: 'b'.repeat(40) };
        },
      },
      { ...base, enabled: true },
    );
    await expect(creation.create()).rejects.toThrow();
    expect(creation.uncertainAgentId).toBe('done');
    expect(creation.created).toEqual([]);
  });
});
