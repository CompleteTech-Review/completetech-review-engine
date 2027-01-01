import { describe, expect, it } from 'vitest';
import { planAgentCheckResume } from '../src/agent-check-resume-plan.js';
import { createPerAgentChecks } from '../src/per-agent-check.js';
import type { CheckRunRecord } from '../src/check-run.js';

const base = {
  enabled: true,
  inventoryComplete: true as const,
  runId: 'run-1',
  headSha: 'a'.repeat(40),
  dashboardOrigin: 'https://app.example.test',
  specialists: [
    { agentId: 'first', status: 'completed' as const },
    { agentId: 'second', status: 'completed' as const },
    { agentId: 'third', status: 'completed' as const },
    { agentId: 'skipped', status: 'skipped' as const },
  ],
};

function record(
  agentId: string,
  id: number,
  overrides: Partial<CheckRunRecord> = {},
): CheckRunRecord {
  return {
    id,
    name: `CompleteTech Review / ${agentId}`,
    headSha: base.headSha,
    externalId: `run:${base.runId}:agent:${agentId}`,
    status: 'queued',
    conclusion: null,
    detailsUrl: `${base.dashboardOrigin}/dashboard/runs/${base.runId}`,
    ...overrides,
  };
}

describe('agent resume record lifecycle states', () => {
  it('accepts valid advancement from a queued confirmation', () => {
    const queued = record('first', 1);
    const inProgress = record('first', 1, { status: 'in_progress' });
    const completed = record('second', 2, { status: 'completed', conclusion: 'success' });
    const plan = planAgentCheckResume({
      ...base,
      priorConfirmations: [{ agentId: 'first', check: queued }],
      inventory: [inProgress, completed],
    });

    expect(plan.confirmedAgentIds).toEqual(['first', 'second']);
    expect(plan.unresolvedAgentIds).toEqual([]);
  });

  it.each([
    ['queued with terminal conclusion', { status: 'queued', conclusion: 'success' }],
    ['in progress with conclusion', { status: 'in_progress', conclusion: 'failure' }],
    ['completed without conclusion', { status: 'completed', conclusion: null }],
    ['completed with unknown conclusion', { status: 'completed', conclusion: 'unknown' }],
    ['unknown status', { status: 'waiting', conclusion: null }],
  ])('holds %s inventory evidence unresolved', (_label, state) => {
    const plan = planAgentCheckResume({
      ...base,
      uncertainAgentId: 'first',
      inventory: [record('first', 3, state as Partial<CheckRunRecord>)],
    });

    expect(plan.unresolvedAgentIds).toEqual(['first']);
    expect(plan.remainingSpecialists.map(({ agentId }) => agentId)).toEqual(['second', 'third']);
  });

  it('holds inventory that contradicts a prior confirmation', () => {
    const plan = planAgentCheckResume({
      ...base,
      priorConfirmations: [
        {
          agentId: 'first',
          check: record('first', 4, { status: 'completed', conclusion: 'success' }),
        },
      ],
      inventory: [record('first', 4)],
    });

    expect(plan.unresolvedAgentIds).toEqual(['first']);
    expect(plan.remainingSpecialists.map(({ agentId }) => agentId)).toEqual(['second', 'third']);
  });

  it('passes only eligible unsent agents to creation', async () => {
    const plan = planAgentCheckResume({
      ...base,
      priorConfirmations: [{ agentId: 'first', check: record('first', 5) }],
      uncertainAgentId: 'second',
      inventory: [
        record('first', 5),
        record('second', 6, { detailsUrl: 'https://elsewhere.test' }),
      ],
    });
    const writes: string[] = [];
    const creation = createPerAgentChecks(
      {
        async create(request) {
          writes.push(request.external_id);
          return record('new', 7, {
            name: request.name,
            headSha: request.head_sha,
            externalId: request.external_id,
            detailsUrl: request.details_url,
          });
        },
      },
      { ...base, specialists: plan.remainingSpecialists },
    );

    await creation.create();

    expect(writes).toEqual(['run:run-1:agent:third']);
    expect(plan.confirmedAgentIds).toEqual(['first']);
    expect(plan.unresolvedAgentIds).toEqual(['second']);
    expect(plan.remainingSpecialists.map(({ agentId }) => agentId)).toEqual(['third']);
  });
});
