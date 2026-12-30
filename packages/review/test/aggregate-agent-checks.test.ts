import { describe, expect, it } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  CheckRunLifecycleError,
  composeConsolidatedReview,
  createAggregateCheckLifecycle,
  createPerAgentChecks,
  renderDryRunPayload,
  runMockReview,
  type CheckRunCreateRequest,
  type CheckRunRecord,
  type CheckRunUpdateRequest,
  type CheckRunWriter,
  type PerAgentCheckCreateRequest,
  type PerAgentCheckWriter,
} from '../src/index.js';

const headSha = 'a'.repeat(40);
const dashboardOrigin = 'https://app.example.test';

function recordingWriter(mismatchAgent?: string) {
  const creates: (CheckRunCreateRequest | PerAgentCheckCreateRequest)[] = [];
  const updates: { id: number; request: CheckRunUpdateRequest }[] = [];
  const records = new Map<number, CheckRunRecord>();
  let nextId = 100;

  const create = async (
    request: CheckRunCreateRequest | PerAgentCheckCreateRequest,
  ): Promise<CheckRunRecord> => {
    creates.push(request);
    const id = nextId++;
    const record: CheckRunRecord = {
      id,
      name: request.name,
      headSha: request.head_sha,
      externalId: request.external_id,
      status: 'queued',
      conclusion: null,
      detailsUrl: request.details_url,
    };
    const returned = request.name.endsWith(` / ${mismatchAgent}`)
      ? { ...record, headSha: 'b'.repeat(40) }
      : record;
    records.set(id, record);
    return returned;
  };

  const aggregateWriter: CheckRunWriter = {
    create: (request) => create(request),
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
  const agentWriter: PerAgentCheckWriter = { create };

  return { aggregateWriter, agentWriter, creates, updates };
}

describe('aggregate and specialist check integration', () => {
  it('keeps one stable aggregate gate when optional specialist checks are enabled or disabled', async () => {
    const result = await runMockReview({
      tenantId: 'tenant-1',
      repository: 'example/repo',
      pullRequestNumber: 17,
      headSha,
      files: [{ path: 'src/review.ts', content: 'export const reviewed = true;\n' }],
      specialists: [
        { agentId: 'complete', status: 'completed' },
        { agentId: 'skipped', status: 'skipped' },
        { agentId: 'missing', status: 'missing' },
        { agentId: 'failed', status: 'failed' },
      ],
    });
    const payload = composeConsolidatedReview(result);
    const { aggregateWriter, agentWriter, creates, updates } = recordingWriter();
    const lifecycle = createAggregateCheckLifecycle(aggregateWriter, {
      runId: result.runId,
      headSha: result.headSha,
      dashboardOrigin,
      now: () => new Date('2026-12-30T12:00:00.000Z'),
    });

    await lifecycle.queue();
    await lifecycle.start();
    const aggregate = await lifecycle.complete({ runId: payload.runId, check: payload.check });
    const created = await createPerAgentChecks(agentWriter, {
      enabled: true,
      runId: result.runId,
      headSha: result.headSha,
      dashboardOrigin,
      specialists: result.workflowState.specialistResults.map(({ agentId, status }) => ({
        agentId,
        status,
      })),
    }).create();

    expect(result.workflowState.state).toBe('failed');
    expect(payload.check).toMatchObject({
      name: AGGREGATE_CHECK_NAME,
      head_sha: headSha,
      status: 'completed',
      conclusion: 'failure',
    });
    expect(aggregate).toMatchObject({
      name: AGGREGATE_CHECK_NAME,
      headSha,
      status: 'completed',
      conclusion: 'failure',
      externalId: `run:${result.runId}`,
      detailsUrl: `${dashboardOrigin}/dashboard/runs/${result.runId}`,
    });
    expect(creates).toEqual([
      {
        name: AGGREGATE_CHECK_NAME,
        head_sha: headSha,
        status: 'queued',
        external_id: `run:${result.runId}`,
        details_url: `${dashboardOrigin}/dashboard/runs/${result.runId}`,
      },
      {
        name: `${AGGREGATE_CHECK_NAME} / complete`,
        head_sha: headSha,
        status: 'queued',
        external_id: `run:${result.runId}:agent:complete`,
        details_url: `${dashboardOrigin}/dashboard/runs/${result.runId}`,
      },
    ]);
    expect(created.map(({ check }) => check.externalId)).toEqual([
      `run:${result.runId}:agent:complete`,
    ]);
    expect(new Set(creates.map(({ external_id }) => external_id)).size).toBe(2);
    expect(updates).toEqual([
      {
        id: 100,
        request: {
          status: 'in_progress',
          started_at: '2026-12-30T12:00:00.000Z',
          details_url: `${dashboardOrigin}/dashboard/runs/${result.runId}`,
        },
      },
      {
        id: 100,
        request: {
          status: 'completed',
          conclusion: 'failure',
          completed_at: '2026-12-30T12:00:00.000Z',
          details_url: `${dashboardOrigin}/dashboard/runs/${result.runId}`,
          output: payload.check.output,
        },
      },
    ]);

    const beforeDisabled = creates.length;
    const disabledPayload = renderDryRunPayload(result, undefined, {
      previewPerAgentChecks: false,
    });
    const disabled = await createPerAgentChecks(agentWriter, {
      enabled: false,
      runId: result.runId,
      headSha: result.headSha,
      dashboardOrigin,
      specialists: result.workflowState.specialistResults.map(({ agentId, status }) => ({
        agentId,
        status,
      })),
    }).create();
    expect(disabled).toEqual([]);
    expect(disabledPayload.check).toEqual(payload.check);
    expect(creates).toHaveLength(beforeDisabled);
    expect(payload.check.name).toBe(AGGREGATE_CHECK_NAME);
    expect(lifecycle.status).toBe('completed');
    expect(lifecycle.checkRunId).toBe(100);
  });

  it('surfaces a mismatched specialist response without retrying or changing aggregate identity', async () => {
    const result = await runMockReview({
      tenantId: 'tenant-1',
      repository: 'example/repo',
      pullRequestNumber: 18,
      headSha,
      files: [{ path: 'src/review.ts', content: 'export const reviewed = true;\n' }],
      specialists: [{ agentId: 'complete', status: 'completed' }],
    });
    const payload = composeConsolidatedReview(result);
    const { aggregateWriter, agentWriter, creates } = recordingWriter('complete');
    const lifecycle = createAggregateCheckLifecycle(aggregateWriter, {
      runId: result.runId,
      headSha: result.headSha,
      dashboardOrigin,
    });
    await lifecycle.queue();
    await lifecycle.start();
    const completed = await lifecycle.complete({ runId: payload.runId, check: payload.check });

    const creation = createPerAgentChecks(agentWriter, {
      enabled: true,
      runId: result.runId,
      headSha: result.headSha,
      dashboardOrigin,
      specialists: result.workflowState.specialistResults.map(({ agentId, status }) => ({
        agentId,
        status,
      })),
    });
    await expect(creation.create()).rejects.toMatchObject({
      name: CheckRunLifecycleError.name,
      reason: 'response',
    });
    expect(creation.uncertainAgentId).toBe('complete');
    await expect(creation.create()).rejects.toMatchObject({ reason: 'transition' });
    expect(creates).toHaveLength(2);
    expect(creates[0]).toMatchObject({
      name: AGGREGATE_CHECK_NAME,
      external_id: `run:${result.runId}`,
    });
    expect(completed).toMatchObject({
      name: AGGREGATE_CHECK_NAME,
      conclusion: payload.check.conclusion,
    });
    expect(lifecycle.checkRunId).toBe(100);
  });
});
