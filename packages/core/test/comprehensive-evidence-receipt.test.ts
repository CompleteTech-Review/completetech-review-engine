import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runComprehensiveSmoke, type Specialist } from '../src/comprehensive-workflow-smoke.js';

const template: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-comprehensive-v1.json', import.meta.url),
    'utf8',
  ),
);
const specialist = (agent: string, evidence: string[], maxCostMicrousd = 100): Specialist => ({
  agent,
  manifestVersion: '1.0.0',
  timeoutMs: 30000,
  maxCostMicrousd,
  evidence,
});

describe('comprehensive evidence receipt', () => {
  it('pins sorted unique requirements separately from the workflow digest', async () => {
    const first = await runComprehensiveSmoke(
      template,
      [specialist('audit', ['z', 'a', 'a'])],
      [],
      async () => ['a'],
    );
    const second = await runComprehensiveSmoke(
      template,
      [specialist('audit', ['a', 'z'])],
      [],
      async () => ['a'],
    );
    const differentRequirements = await runComprehensiveSmoke(
      template,
      [specialist('audit', ['a'])],
      [],
      async () => ['a'],
    );

    expect(first.contentDigest).toBe(second.contentDigest);
    expect(first.evidenceReceipt).toEqual(second.evidenceReceipt);
    expect(first.evidenceReceipt).toEqual([
      {
        agent: 'audit',
        requiredEvidence: ['a', 'z'],
        missingEvidence: ['z'],
        status: 'missing_evidence',
      },
    ]);
    expect(differentRequirements.contentDigest).toBe(first.contentDigest);
    expect(differentRequirements.evidenceReceipt[0]?.status).toBe('succeeded');
    expect(differentRequirements.status).toBe('succeeded');
  });

  it('distinguishes absent, malformed, missing-evidence and measured cost failures', async () => {
    const specs = [
      specialist('absent', ['a']),
      specialist('malformed', ['a']),
      specialist('missing', ['a']),
      specialist('over-budget', ['a'], 5),
    ];
    const result = await runComprehensiveSmoke(template, specs, [], async (agent) => {
      if (agent.agent === 'absent') return undefined;
      if (agent.agent === 'malformed') return { evidence: 'a', costMicrousd: 1 };
      if (agent.agent === 'missing') return { evidence: [], costMicrousd: 1 };
      return { evidence: ['a'], costMicrousd: 6 };
    });

    expect(result.status).toBe('failed');
    expect(result.evidenceReceipt).toEqual([
      {
        agent: 'absent',
        requiredEvidence: ['a'],
        missingEvidence: ['a'],
        status: 'absent_result',
      },
      {
        agent: 'malformed',
        requiredEvidence: ['a'],
        missingEvidence: ['a'],
        status: 'malformed_result',
      },
      {
        agent: 'missing',
        requiredEvidence: ['a'],
        missingEvidence: ['a'],
        status: 'missing_evidence',
      },
      {
        agent: 'over-budget',
        requiredEvidence: ['a'],
        missingEvidence: [],
        status: 'cost_exceeded',
      },
    ]);
    expect(result.replay.prevented).toEqual(['finish']);
  });

  it('records rejected handlers and keeps receipt and ledger order stable on reverse completion', async () => {
    const completion: string[] = [];
    const result = await runComprehensiveSmoke(
      template,
      [specialist('z-slow', ['z']), specialist('a-fast', ['a']), specialist('m-reject', ['m'])],
      [],
      async (agent) => {
        if (agent.agent === 'z-slow') await new Promise((resolve) => setTimeout(resolve, 10));
        if (agent.agent === 'm-reject') throw new Error('synthetic failure');
        completion.push(agent.agent);
        return agent.evidence;
      },
    );

    expect(completion).toEqual(['a-fast', 'z-slow']);
    expect(result.status).toBe('failed');
    expect(result.evidenceReceipt.map((receipt) => receipt.agent)).toEqual([
      'a-fast',
      'm-reject',
      'z-slow',
    ]);
    expect(result.evidenceReceipt[1]).toMatchObject({
      agent: 'm-reject',
      status: 'handler_failed',
      missingEvidence: ['m'],
    });
    expect(result.ledger.records.slice(-3)).toEqual([
      { nodeId: 'agent-a-fast', status: 'succeeded' },
      { nodeId: 'agent-m-reject', status: 'failed' },
      { nodeId: 'agent-z-slow', status: 'succeeded' },
    ]);
    expect(result.replay.prevented).toEqual(['finish']);
  });
});
