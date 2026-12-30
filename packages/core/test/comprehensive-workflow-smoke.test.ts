import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runComprehensiveSmoke, type Specialist } from '../src/comprehensive-workflow-smoke.js';

const template: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-comprehensive-v1.json', import.meta.url),
    'utf8',
  ),
);
const specialist = (agent: string, evidence: string[]): Specialist => ({
  agent,
  manifestVersion: '1.0.0',
  timeoutMs: 30000,
  maxCostMicrousd: 100000,
  evidence,
});
const security = specialist('security', ['diff']);
const tests = specialist('tests', ['test-report']);
const policy = specialist('policy', ['policy-report']);
const handler = async (agent: Specialist) => agent.evidence;

describe('comprehensive offline smoke', () => {
  it.each([
    ['clean', [security], ['start', 'route', 'branch', 'agent-policy', 'agent-security', 'finish']],
    [
      'changed',
      [security, tests],
      ['start', 'route', 'branch', 'agent-policy', 'agent-security', 'agent-tests', 'finish'],
    ],
  ])(
    'runs the %s fixture including mandatory work exactly once',
    async (_name, applicable, trace) => {
      const result = await runComprehensiveSmoke(template, applicable, [policy, security], handler);
      expect(result.status).toBe('succeeded');
      expect(result.trace).toEqual(trace);
      expect(
        result.document.nodes
          .filter((n) => n.type === 'specialist_agent')
          .map((n) => n.config.agent),
      ).toEqual(trace.filter((id) => id.startsWith('agent-')).map((id) => id.slice(6)));
      expect(result.replay).toMatchObject({ ready: [], waiting: [], prevented: [] });
    },
  );

  it('does not finish when evidence is missing or a branch fails', async () => {
    const result = await runComprehensiveSmoke(
      template,
      [security, tests],
      [policy],
      async (agent) => {
        if (agent.agent === 'tests') throw new Error('failed');
        return agent.agent === 'security' ? [] : agent.evidence;
      },
    );
    expect(result.status).toBe('failed');
    expect(result.trace).toEqual([
      'start',
      'route',
      'branch',
      'agent-policy',
      'agent-security',
      'agent-tests',
    ]);
    expect(result.ledger.records).toEqual(
      expect.arrayContaining([
        { nodeId: 'agent-security', status: 'failed' },
        { nodeId: 'agent-tests', status: 'failed' },
      ]),
    );
    expect(result.replay.prevented).toEqual(['finish']);
  });

  it('accepts measured usage at the pinned ceiling and rejects one unit over', async () => {
    const atLimit = await runComprehensiveSmoke(template, [security], [], async (agent) => ({
      evidence: agent.evidence,
      costMicrousd: agent.maxCostMicrousd,
    }));
    expect(atLimit.status).toBe('succeeded');

    const overLimit = await runComprehensiveSmoke(template, [security], [], async (agent) => ({
      evidence: agent.evidence,
      costMicrousd: agent.maxCostMicrousd + 1,
    }));
    expect(overLimit.status).toBe('failed');
    expect(overLimit.replay.prevented).toEqual(['finish']);
  });

  it.each([
    ['negative', -1],
    ['fractional', 0.5],
    ['unsafe', Number.MAX_SAFE_INTEGER + 1],
    ['malformed', '1'],
  ])('rejects %s measured usage', async (_name, costMicrousd) => {
    const result = await runComprehensiveSmoke(template, [security], [], async (agent) => ({
      evidence: agent.evidence,
      costMicrousd,
    }));
    expect(result.status).toBe('failed');
  });

  it('fails measured work for missing evidence even when it stays within budget', async () => {
    const result = await runComprehensiveSmoke(template, [security], [], async () => ({
      evidence: [],
      costMicrousd: 0,
    }));
    expect(result.status).toBe('failed');
    expect(result.replay.prevented).toEqual(['finish']);
  });

  it('uses each original ceiling and preserves sorted ledger order when branches finish out of order', async () => {
    const low = { ...specialist('a-low', ['diff']), maxCostMicrousd: 2 };
    const high = { ...specialist('z-high', ['diff']), maxCostMicrousd: 9 };
    const completion: string[] = [];
    const result = await runComprehensiveSmoke(template, [high, low], [], async (agent) => {
      if (agent.agent === 'a-low') {
        agent.maxCostMicrousd = 100;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      completion.push(agent.agent);
      return { evidence: agent.evidence, costMicrousd: agent.agent === 'a-low' ? 3 : 9 };
    });
    expect(completion).toEqual(['z-high', 'a-low']);
    expect(result.status).toBe('failed');
    expect(result.ledger.records.map((record) => record.nodeId)).toEqual([
      'start',
      'route',
      'branch',
      'agent-a-low',
      'agent-z-high',
    ]);
    expect(result.ledger.records.slice(-2)).toEqual([
      { nodeId: 'agent-a-low', status: 'failed' },
      { nodeId: 'agent-z-high', status: 'succeeded' },
    ]);
  });

  it('rejects conflicting identities and invalid templates before invoking handlers', async () => {
    let calls = 0;
    const invoke = async () => {
      calls++;
      return [];
    };
    await expect(
      runComprehensiveSmoke(template, [security], [specialist('security', ['other'])], invoke),
    ).rejects.toThrow();
    await expect(runComprehensiveSmoke({}, [security], [], invoke)).rejects.toThrow();
    expect(calls).toBe(0);
  });

  it('bounds the graph and branch concurrency', async () => {
    let active = 0,
      peak = 0;
    const many = Array.from({ length: 8 }, (_, i) => specialist(`agent${i}`, ['diff']));
    const result = await runComprehensiveSmoke(template, many, [], async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active--;
      return ['diff'];
    });
    expect(result.status).toBe('succeeded');
    expect(peak).toBe(2);
    await expect(
      runComprehensiveSmoke(
        template,
        Array.from({ length: 125 }, (_, i) => specialist(`agent${i}`, [])),
        [],
        handler,
      ),
    ).rejects.toThrow();
  });
});
