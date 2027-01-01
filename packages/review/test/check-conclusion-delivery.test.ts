import { describe, expect, it } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  CheckRunLifecycleError,
  composeConsolidatedReview,
  createAggregateCheckLifecycle,
  runMockReview,
  type CheckRunCreateRequest,
  type CheckRunRecord,
  type CheckRunUpdateRequest,
  type CheckRunWriter,
  type MockReviewResult,
} from '../src/index.js';

const headSha = 'a'.repeat(40);
const dashboardOrigin = 'https://app.example.test';
const fixed = () => new Date('2026-12-30T12:00:00.000Z');

const scenarios = [
  { state: 'approved', conclusion: 'success' },
  { state: 'approved_with_notes', conclusion: 'success' },
  { state: 'changes_requested', conclusion: 'failure' },
  { state: 'disputed', conclusion: 'action_required' },
  { state: 'human_review', conclusion: 'action_required' },
  { state: 'incomplete', conclusion: 'action_required' },
  { state: 'incomplete', conclusion: 'success', failureMode: 'fail_open' },
  { state: 'failed', conclusion: 'failure' },
] as const;

function syntheticResult(
  base: MockReviewResult,
  scenario: (typeof scenarios)[number],
): MockReviewResult {
  const { state } = scenario;
  const blocking = state === 'changes_requested' || state === 'failed';
  const requiresHuman = state === 'disputed' || state === 'human_review' || state === 'incomplete';
  return {
    ...base,
    failureMode: 'failureMode' in scenario ? scenario.failureMode : 'fail_closed',
    requiredWorkAffected: state === 'incomplete' || state === 'failed',
    blockingFindingPresent: state === 'changes_requested',
    decision: {
      ...base.decision,
      outcome: blocking ? 'blocking' : 'non_blocking',
      blocking,
    },
    workflowState: {
      ...base.workflowState,
      state,
      blocking,
      requiresHuman,
      reasons: [`synthetic ${state} result`],
    },
  } as MockReviewResult;
}

function recordingWriter(options: {
  runId: string;
  initial?: CheckRunRecord;
  completionResponseConclusion?: string;
}) {
  const creates: CheckRunCreateRequest[] = [];
  const updates: { id: number; request: CheckRunUpdateRequest }[] = [];
  const records = new Map<number, CheckRunRecord>();
  if (options.initial) records.set(options.initial.id, options.initial);
  const writer: CheckRunWriter = {
    async create(request) {
      creates.push(request);
      const record: CheckRunRecord = {
        id: 41,
        name: request.name,
        headSha: request.head_sha,
        externalId: request.external_id,
        status: 'queued',
        conclusion: null,
        detailsUrl: request.details_url,
      };
      records.set(record.id, record);
      return record;
    },
    async get(id) {
      const record = records.get(id);
      if (!record) throw new Error(`unknown check ${id}`);
      return record;
    },
    async update(id, request) {
      updates.push({ id, request });
      const previous = records.get(id);
      if (!previous) throw new Error(`unknown check ${id}`);
      const record: CheckRunRecord = {
        ...previous,
        status: request.status,
        conclusion:
          request.status === 'completed'
            ? (options.completionResponseConclusion ?? request.conclusion)
            : null,
        detailsUrl: request.details_url,
      };
      records.set(id, record);
      return record;
    },
  };
  return { writer, creates, updates };
}

describe('workflow conclusion delivery', () => {
  it('delivers every workflow mapping through the composed check on fresh and resumed runs', async () => {
    const base = await runMockReview({
      tenantId: 'tenant-1',
      repository: 'example/repo',
      pullRequestNumber: 17,
      headSha,
      files: [{ path: 'src/review.ts', content: 'export const reviewed = true;\n' }],
    });

    for (const scenario of scenarios) {
      const result = syntheticResult(base, scenario);
      const payload = composeConsolidatedReview(result);
      expect(payload.summary.workflowState).toBe(scenario.state);
      expect(payload.check.conclusion).toBe(scenario.conclusion);
      const detailsUrl = `${dashboardOrigin}/dashboard/runs/${result.runId}`;
      const fresh = recordingWriter({ runId: result.runId });
      const freshLifecycle = createAggregateCheckLifecycle(fresh.writer, {
        runId: result.runId,
        headSha,
        dashboardOrigin,
        now: fixed,
      });
      await freshLifecycle.queue();
      await freshLifecycle.start();
      const completed = await freshLifecycle.complete({
        runId: payload.runId,
        check: payload.check,
      });
      expect(completed.conclusion).toBe(scenario.conclusion);
      expect(fresh.creates).toHaveLength(1);
      expect(fresh.creates[0]).toMatchObject({
        head_sha: headSha,
        external_id: `run:${result.runId}`,
        details_url: detailsUrl,
      });
      expect(fresh.updates.map(({ request }) => request.details_url)).toEqual([
        detailsUrl,
        detailsUrl,
      ]);
      expect(fresh.updates[0]?.request.status).toBe('in_progress');
      expect(fresh.updates[1]?.request).toMatchObject({
        status: 'completed',
        conclusion: scenario.conclusion,
      });

      const resumed = recordingWriter({
        runId: result.runId,
        initial: {
          id: 41,
          name: AGGREGATE_CHECK_NAME,
          headSha,
          externalId: `run:${result.runId}`,
          status: 'in_progress',
          conclusion: null,
          detailsUrl,
        },
      });
      const resumedLifecycle = createAggregateCheckLifecycle(resumed.writer, {
        runId: result.runId,
        headSha,
        dashboardOrigin,
        existing: { id: 41, status: 'in_progress' },
        now: fixed,
      });
      const resumedCompleted = await resumedLifecycle.complete({
        runId: payload.runId,
        check: payload.check,
      });
      expect(resumedCompleted.conclusion).toBe(scenario.conclusion);
      expect(resumed.creates).toEqual([]);
      expect(resumed.updates).toHaveLength(1);
      expect(resumed.updates[0]?.request).toMatchObject({
        status: 'completed',
        conclusion: scenario.conclusion,
        details_url: detailsUrl,
      });
      expect(resumedLifecycle.detailsUrl).toBe(detailsUrl);
    }
  });

  it('marks a mismatched accepted completion uncertain and refuses another terminal write', async () => {
    const base = await runMockReview({
      tenantId: 'tenant-1',
      repository: 'example/repo',
      pullRequestNumber: 18,
      headSha,
      files: [{ path: 'src/review.ts', content: 'export const reviewed = true;\n' }],
    });
    const result = syntheticResult(base, scenarios[0]);
    const payload = composeConsolidatedReview(result);
    const detailsUrl = `${dashboardOrigin}/dashboard/runs/${result.runId}`;
    const recorded = recordingWriter({
      runId: result.runId,
      initial: {
        id: 41,
        name: AGGREGATE_CHECK_NAME,
        headSha,
        externalId: `run:${result.runId}`,
        status: 'in_progress',
        conclusion: null,
        detailsUrl,
      },
      completionResponseConclusion: 'neutral',
    });
    const lifecycle = createAggregateCheckLifecycle(recorded.writer, {
      runId: result.runId,
      headSha,
      dashboardOrigin,
      existing: { id: 41, status: 'in_progress' },
      now: fixed,
    });

    await expect(
      lifecycle.complete({ runId: payload.runId, check: payload.check }),
    ).rejects.toMatchObject({
      name: CheckRunLifecycleError.name,
      reason: 'response',
    });
    expect(lifecycle.status).toBe('update_uncertain');
    await expect(
      lifecycle.complete({ runId: payload.runId, check: payload.check }),
    ).rejects.toMatchObject({
      name: CheckRunLifecycleError.name,
      reason: 'transition',
    });
    expect(recorded.updates).toHaveLength(1);
    expect(recorded.updates[0]?.request).toMatchObject({
      status: 'completed',
      conclusion: 'success',
      details_url: detailsUrl,
    });
  });
});
