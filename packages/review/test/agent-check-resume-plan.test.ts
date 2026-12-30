import { describe, expect, it } from 'vitest';
import { planAgentCheckResume } from '../src/agent-check-resume-plan.js';
import { createPerAgentChecks, type PerAgentCheckCreateRequest } from '../src/per-agent-check.js';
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
    { agentId: 'failed', status: 'failed' as const },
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

describe('agent check resume plan', () => {
  it('reconciles a lost second response and sends only the proven unsent remainder', async () => {
    const priorConfirmations = [{ agentId: 'first', check: record('first', 11) }];
    const plan = planAgentCheckResume({
      ...base,
      uncertainAgentId: 'second',
      priorConfirmations,
      inventory: [record('first', 11), record('second', 12)],
    });
    const calls: PerAgentCheckCreateRequest[] = [];
    const creation = createPerAgentChecks(
      {
        async create(request) {
          calls.push(request);
          return {
            id: 13,
            name: request.name,
            headSha: request.head_sha,
            externalId: request.external_id,
            status: 'queued',
            conclusion: null,
            detailsUrl: request.details_url,
          };
        },
      },
      { ...base, specialists: plan.remainingSpecialists },
    );

    await creation.create();

    expect(plan.confirmedAgentIds).toEqual(['first', 'second']);
    expect(plan.unresolvedAgentIds).toEqual([]);
    expect(plan.remainingSpecialists).toEqual([{ agentId: 'third', status: 'completed' }]);
    expect(calls.map(({ external_id }) => external_id)).toEqual(['run:run-1:agent:third']);
  });

  it('allows the later specialist after cancellation before its create', () => {
    const plan = planAgentCheckResume({
      ...base,
      priorConfirmations: [{ agentId: 'first', check: record('first', 21) }],
      inventory: [record('first', 21)],
    });

    expect(plan.confirmedAgentIds).toEqual(['first']);
    expect(plan.remainingSpecialists.map(({ agentId }) => agentId)).toEqual(['second', 'third']);
    expect(plan.unresolvedAgentIds).toEqual([]);
  });

  it('holds an uncertain agent when inventory identity conflicts', () => {
    const plan = planAgentCheckResume({
      ...base,
      uncertainAgentId: 'second',
      inventory: [
        record('second', 31, { detailsUrl: 'https://app.example.test/dashboard/runs/other' }),
      ],
    });

    expect(plan.unresolvedAgentIds).toEqual(['second']);
    expect(plan.remainingSpecialists.map(({ agentId }) => agentId)).toEqual(['first', 'third']);
  });

  it('retains ambiguity when the uncertain agent is absent from inventory', () => {
    const plan = planAgentCheckResume({
      ...base,
      uncertainAgentId: 'second',
      inventory: [],
    });

    expect(plan.unresolvedAgentIds).toEqual(['second']);
    expect(plan.remainingSpecialists.map(({ agentId }) => agentId)).toEqual(['first', 'third']);
  });

  it('does not plan writes when disabled and excludes skipped or failed specialists', () => {
    const disabled = planAgentCheckResume({ ...base, enabled: false, inventory: [] });
    const enabled = planAgentCheckResume({ ...base, inventory: [] });

    expect(disabled.remainingSpecialists).toEqual([]);
    expect(enabled.remainingSpecialists.map(({ agentId }) => agentId)).toEqual([
      'first',
      'second',
      'third',
    ]);
  });

  it('does not treat an incomplete inventory as proof that a create was unsent', () => {
    expect(() =>
      planAgentCheckResume({ ...base, inventoryComplete: false as never, inventory: [] }),
    ).toThrow('complete check inventory is required');
  });
});
