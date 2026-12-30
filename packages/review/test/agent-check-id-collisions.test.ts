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

async function runRemainingThroughWriter(
  plan: ReturnType<typeof planAgentCheckResume>,
): Promise<string[]> {
  const calls: PerAgentCheckCreateRequest[] = [];
  const creation = createPerAgentChecks(
    {
      async create(request) {
        calls.push(request);
        return {
          id: 500 + calls.length,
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
  return calls.map(({ external_id }) => external_id);
}

describe('agent check numeric ID collisions', () => {
  it('holds both owners unresolved on an inventory-only collision and only writes the unaffected third specialist', async () => {
    const plan = planAgentCheckResume({
      ...base,
      inventory: [record('first', 101), record('second', 101)],
    });

    expect(plan.confirmedAgentIds).toEqual([]);
    expect(plan.unresolvedAgentIds).toEqual(['first', 'second']);
    expect(plan.remainingSpecialists).toEqual([{ agentId: 'third', status: 'completed' }]);
    expect(await runRemainingThroughWriter(plan)).toEqual(['run:run-1:agent:third']);
  });

  it('holds both owners unresolved on a cross-source collision between prior confirmation and inventory', async () => {
    const plan = planAgentCheckResume({
      ...base,
      priorConfirmations: [{ agentId: 'first', check: record('first', 202) }],
      inventory: [record('second', 202)],
    });

    expect(plan.confirmedAgentIds).toEqual([]);
    expect(plan.unresolvedAgentIds).toEqual(['first', 'second']);
    expect(plan.remainingSpecialists).toEqual([{ agentId: 'third', status: 'completed' }]);
    expect(await runRemainingThroughWriter(plan)).toEqual(['run:run-1:agent:third']);
  });

  it('holds both owners unresolved on a prior-only collision with empty inventory', async () => {
    const plan = planAgentCheckResume({
      ...base,
      priorConfirmations: [
        { agentId: 'first', check: record('first', 303) },
        { agentId: 'second', check: record('second', 303) },
      ],
      inventory: [],
    });

    expect(plan.confirmedAgentIds).toEqual([]);
    expect(plan.unresolvedAgentIds).toEqual(['first', 'second']);
    expect(plan.remainingSpecialists).toEqual([{ agentId: 'third', status: 'completed' }]);
    expect(await runRemainingThroughWriter(plan)).toEqual(['run:run-1:agent:third']);
  });

  it('detects collisions identically when specialist, prior, and inventory input order is reversed', async () => {
    const reversedSpecialists = [...base.specialists].reverse();
    const inventoryOnly = planAgentCheckResume({
      ...base,
      specialists: reversedSpecialists,
      inventory: [record('second', 101), record('first', 101)],
    });
    const crossSource = planAgentCheckResume({
      ...base,
      specialists: reversedSpecialists,
      priorConfirmations: [{ agentId: 'second', check: record('second', 202) }],
      inventory: [record('first', 202)],
    });
    const priorOnly = planAgentCheckResume({
      ...base,
      specialists: reversedSpecialists,
      priorConfirmations: [
        { agentId: 'second', check: record('second', 303) },
        { agentId: 'first', check: record('first', 303) },
      ],
      inventory: [],
    });

    for (const plan of [inventoryOnly, crossSource, priorOnly]) {
      expect(plan.confirmedAgentIds).toEqual([]);
      expect([...plan.unresolvedAgentIds].sort()).toEqual(['first', 'second']);
      expect(plan.remainingSpecialists).toEqual([{ agentId: 'third', status: 'completed' }]);
      expect(await runRemainingThroughWriter(plan)).toEqual(['run:run-1:agent:third']);
    }
  });

  it('preserves matching prior and remote evidence for the same specialist', () => {
    const plan = planAgentCheckResume({
      ...base,
      priorConfirmations: [{ agentId: 'first', check: record('first', 404) }],
      inventory: [record('first', 404), record('second', 405)],
    });

    expect(plan.confirmedAgentIds).toEqual(['first', 'second']);
    expect(plan.unresolvedAgentIds).toEqual([]);
    expect(plan.remainingSpecialists).toEqual([{ agentId: 'third', status: 'completed' }]);
  });

  it('preserves disabled behavior and excludes skipped and failed specialists even when IDs collide', () => {
    const disabled = planAgentCheckResume({
      ...base,
      enabled: false,
      priorConfirmations: [{ agentId: 'first', check: record('first', 505) }],
      inventory: [record('second', 505)],
    });

    expect(disabled.confirmedAgentIds).toEqual([]);
    expect(disabled.unresolvedAgentIds).toEqual([]);
    expect(disabled.remainingSpecialists).toEqual([]);
  });
});
