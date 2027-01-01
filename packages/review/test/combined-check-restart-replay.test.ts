import { describe, expect, it } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  buildRunId,
  composeConsolidatedReview,
  createAggregateCheckLifecycle,
  createPerAgentChecks,
  runMockReview,
  type CheckRunCreateRequest,
  type CheckRunRecord,
  type CheckRunUpdateRequest,
  type CheckRunWriter,
  type PerAgentCheckCreateRequest,
  type PerAgentCheckWriter,
} from '../src/index.js';
import { planAgentCheckResume } from '../src/agent-check-resume-plan.js';

const headSha = 'c'.repeat(40);
const runId = buildRunId({
  tenantId: 'tenant-replay',
  repository: 'example/repo',
  pullRequestNumber: 41,
  headSha,
});
const dashboardOrigin = 'https://app.example.test';
const detailsUrl = `${dashboardOrigin}/dashboard/runs/${runId}`;
const specialists = [
  { agentId: 'alpha', status: 'completed' as const },
  { agentId: 'beta', status: 'completed' as const },
  { agentId: 'gamma', status: 'completed' as const },
  { agentId: 'skipped-agent', status: 'skipped' as const },
];

function harness(options: { loseAckFor?: string; loseObservationFor?: string } = {}) {
  const creates: (CheckRunCreateRequest | PerAgentCheckCreateRequest)[] = [];
  const updates: { id: number; request: CheckRunUpdateRequest }[] = [];
  const records = new Map<number, CheckRunRecord>();
  let nextId = 700;

  const createRecord = (
    request: CheckRunCreateRequest | PerAgentCheckCreateRequest,
  ): CheckRunRecord => {
    const record: CheckRunRecord = {
      id: nextId++,
      name: request.name,
      headSha: request.head_sha,
      externalId: request.external_id,
      status: 'queued',
      conclusion: null,
      detailsUrl: request.details_url,
    };
    records.set(record.id, record);
    return record;
  };

  const aggregateWriter: CheckRunWriter = {
    async create(request) {
      creates.push(request);
      return createRecord(request);
    },
    async get(id) {
      const record = records.get(id);
      if (!record) throw new Error(`unknown check run ${id}`);
      return record;
    },
    async update(id, request) {
      updates.push({ id, request });
      const previous = records.get(id);
      if (!previous) throw new Error(`unknown check run ${id}`);
      const record: CheckRunRecord = {
        ...previous,
        status: request.status,
        conclusion: request.status === 'completed' ? request.conclusion : null,
      };
      records.set(id, record);
      return record;
    },
  };
  const agentWriter: PerAgentCheckWriter = {
    async create(request) {
      creates.push(request);
      if (request.external_id === options.loseObservationFor) {
        throw new Error(`no observed create for ${request.external_id}`);
      }
      const record = createRecord(request);
      if (request.external_id === options.loseAckFor) {
        throw new Error(`acknowledgement lost for ${request.external_id}`);
      }
      return record;
    },
  };

  return {
    aggregateWriter,
    agentWriter,
    creates,
    updates,
    inventory: () => [...records.values()],
  };
}

async function composedReview() {
  const result = await runMockReview({
    tenantId: 'tenant-replay',
    repository: 'example/repo',
    pullRequestNumber: 41,
    headSha,
    files: [{ path: 'src/review.ts', content: 'export const reviewed = true;\n' }],
    specialists,
  });
  return composeConsolidatedReview(result);
}

const externalIdFor = (agentId: string) => `run:${runId}:agent:${agentId}`;

describe('combined aggregate and specialist restart replay', () => {
  it('restarts a running aggregate, reconciles an optional lost acknowledgement, and finishes only eligible agents', async () => {
    const payload = await composedReview();
    const state = harness({ loseAckFor: externalIdFor('beta') });
    const firstAggregate = createAggregateCheckLifecycle(state.aggregateWriter, {
      runId,
      headSha,
      dashboardOrigin,
      now: () => new Date('2026-12-31T12:00:00.000Z'),
    });
    await firstAggregate.queue();
    await firstAggregate.start();

    const firstAgents = createPerAgentChecks(state.agentWriter, {
      enabled: true,
      runId,
      headSha,
      dashboardOrigin,
      specialists,
    });
    await expect(firstAgents.create()).rejects.toThrow(
      `acknowledgement lost for ${externalIdFor('beta')}`,
    );
    expect(firstAgents.created.map(({ agentId }) => agentId)).toEqual(['alpha']);
    expect(firstAgents.uncertainAgentId).toBe('beta');

    const aggregateRecord = state
      .inventory()
      .find((record) => record.externalId === `run:${runId}`)!;
    expect(aggregateRecord).toMatchObject({
      name: AGGREGATE_CHECK_NAME,
      headSha,
      externalId: `run:${runId}`,
      status: 'in_progress',
      detailsUrl,
    });
    const restartedAggregate = createAggregateCheckLifecycle(state.aggregateWriter, {
      runId,
      headSha,
      dashboardOrigin,
      existing: { id: aggregateRecord.id, status: aggregateRecord.status },
      now: () => new Date('2026-12-31T12:01:00.000Z'),
    });
    expect(restartedAggregate.status).toBe('in_progress');
    const completed = await restartedAggregate.complete(payload);

    const resume = planAgentCheckResume({
      enabled: true,
      inventoryComplete: true,
      runId,
      headSha,
      dashboardOrigin,
      specialists,
      priorConfirmations: firstAgents.created,
      ...(firstAgents.uncertainAgentId === undefined
        ? {}
        : { uncertainAgentId: firstAgents.uncertainAgentId }),
      inventory: state.inventory(),
    });
    expect(resume.confirmedAgentIds).toEqual(['alpha', 'beta']);
    expect(resume.unresolvedAgentIds).toEqual([]);
    expect(resume.remainingSpecialists).toEqual([{ agentId: 'gamma', status: 'completed' }]);

    const secondAgents = createPerAgentChecks(state.agentWriter, {
      enabled: true,
      runId,
      headSha,
      dashboardOrigin,
      specialists: resume.remainingSpecialists,
    });
    await secondAgents.create();

    expect(completed).toMatchObject({
      id: aggregateRecord.id,
      name: AGGREGATE_CHECK_NAME,
      headSha,
      status: 'completed',
      detailsUrl,
    });
    expect(state.creates.map(({ external_id }) => external_id)).toEqual([
      `run:${runId}`,
      externalIdFor('alpha'),
      externalIdFor('beta'),
      externalIdFor('gamma'),
    ]);
    expect(state.updates.map(({ id, request }) => [id, request.status])).toEqual([
      [aggregateRecord.id, 'in_progress'],
      [aggregateRecord.id, 'completed'],
    ]);
    expect(
      state.inventory().filter(({ externalId }) => externalId === `run:${runId}`),
    ).toHaveLength(1);
    expect(
      state.creates.filter(({ external_id }) => external_id === externalIdFor('alpha')),
    ).toHaveLength(1);
    expect(
      state.creates.filter(({ external_id }) => external_id === externalIdFor('beta')),
    ).toHaveLength(1);
    expect(
      state.creates.some(({ external_id }) => external_id === externalIdFor('skipped-agent')),
    ).toBe(false);
    expect(
      state
        .inventory()
        .every(
          ({ headSha: recordedHead, detailsUrl: recordedUrl }) =>
            recordedHead === headSha && recordedUrl === detailsUrl,
        ),
    ).toBe(true);
  });

  it('keeps an optional write with no observation unresolved and never mistakes the aggregate for it', async () => {
    const state = harness({ loseObservationFor: externalIdFor('beta') });
    const aggregate = createAggregateCheckLifecycle(state.aggregateWriter, {
      runId,
      headSha,
      dashboardOrigin,
    });
    await aggregate.queue();
    await aggregate.start();
    const agents = createPerAgentChecks(state.agentWriter, {
      enabled: true,
      runId,
      headSha,
      dashboardOrigin,
      specialists,
    });
    await expect(agents.create()).rejects.toThrow(
      `no observed create for ${externalIdFor('beta')}`,
    );

    const plan = planAgentCheckResume({
      enabled: true,
      inventoryComplete: true,
      runId,
      headSha,
      dashboardOrigin,
      specialists,
      priorConfirmations: agents.created,
      ...(agents.uncertainAgentId === undefined
        ? {}
        : { uncertainAgentId: agents.uncertainAgentId }),
      inventory: state.inventory(),
    });
    expect(plan.confirmedAgentIds).toEqual(['alpha']);
    expect(plan.unresolvedAgentIds).toEqual(['beta']);
    expect(plan.remainingSpecialists.map(({ agentId }) => agentId)).toEqual(['gamma']);
    expect(state.inventory().find(({ externalId }) => externalId === `run:${runId}`)?.name).toBe(
      AGGREGATE_CHECK_NAME,
    );
    expect(plan.confirmedAgentIds).not.toContain('beta');
    expect(plan.unresolvedAgentIds).not.toContain('alpha');
  });

  it('does not publish optional checks when the restarted run has publication disabled', async () => {
    const state = harness();
    const firstAggregate = createAggregateCheckLifecycle(state.aggregateWriter, {
      runId,
      headSha,
      dashboardOrigin,
    });
    await firstAggregate.queue();
    await firstAggregate.start();
    const aggregateRecord = state.inventory()[0]!;
    const restartedAggregate = createAggregateCheckLifecycle(state.aggregateWriter, {
      runId,
      headSha,
      dashboardOrigin,
      existing: { id: aggregateRecord.id, status: 'in_progress' },
    });
    const payload = await composedReview();
    await restartedAggregate.complete(payload);

    const disabledPlan = planAgentCheckResume({
      enabled: false,
      inventoryComplete: true,
      runId,
      headSha,
      dashboardOrigin,
      specialists,
      inventory: state.inventory(),
    });
    const disabled = createPerAgentChecks(state.agentWriter, {
      enabled: false,
      runId,
      headSha,
      dashboardOrigin,
      specialists,
    });
    expect(await disabled.create()).toEqual([]);
    expect(disabledPlan).toEqual({
      confirmedAgentIds: [],
      unresolvedAgentIds: [],
      remainingSpecialists: [],
    });
    expect(state.creates.map(({ external_id }) => external_id)).toEqual([`run:${runId}`]);
  });
});
