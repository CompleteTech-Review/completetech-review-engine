import { describe, expect, it } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  CheckRunLifecycleError,
  createAggregateCheckLifecycle,
  type CheckRunRecord,
  type CheckRunUpdateRequest,
} from '../src/check-run.js';
import { createPerAgentChecks, type PerAgentCheckCreateRequest } from '../src/per-agent-check.js';
import { createAgentCheckProgress } from '../src/agent-check-progress.js';

const runId = 'run-42';
const headSha = 'a'.repeat(40);
const staleHeadSha = 'b'.repeat(40);
const dashboardOrigin = 'https://app.example.test';
const detailsUrl = `${dashboardOrigin}/dashboard/runs/${runId}`;
const completedOutput = {
  title: 'Security Specialist completed',
  summary: 'No blocking issues found.',
  text: 'Offline synthetic output.',
};

function makeClock(startMs = Date.parse('2026-01-02T03:04:05.000Z')) {
  let current = startMs;
  return () => {
    const value = new Date(current);
    current += 1000;
    return value;
  };
}

function makeStore() {
  let nextId = 100;
  const records = new Map<number, CheckRunRecord>();
  const creates: PerAgentCheckCreateRequest[] = [];
  const gets: number[] = [];
  const updates: Array<{ id: number; request: CheckRunUpdateRequest }> = [];

  const createWriter = {
    async create(request: PerAgentCheckCreateRequest): Promise<CheckRunRecord> {
      creates.push(request);
      const record: CheckRunRecord = {
        id: ++nextId,
        name: request.name,
        headSha: request.head_sha,
        externalId: request.external_id,
        status: 'queued',
        conclusion: null,
        detailsUrl: request.details_url,
      };
      records.set(record.id, record);
      return { ...record };
    },
  };

  const progressWriter = {
    async get(id: number): Promise<CheckRunRecord> {
      gets.push(id);
      const record = records.get(id);
      if (!record) throw new Error(`missing check run ${id}`);
      return { ...record };
    },
    async update(id: number, request: CheckRunUpdateRequest): Promise<CheckRunRecord> {
      updates.push({ id, request });
      const existing = records.get(id);
      if (!existing) throw new Error(`missing check run ${id}`);
      const updated: CheckRunRecord = {
        ...existing,
        status: request.status,
        conclusion: request.status === 'completed' ? request.conclusion : null,
        detailsUrl: request.details_url,
      };
      records.set(id, updated);
      return { ...updated };
    },
  };

  return { records, creates, gets, updates, createWriter, progressWriter };
}

async function createReceipts() {
  const store = makeStore();
  const creation = createPerAgentChecks(store.createWriter, {
    enabled: true,
    runId,
    headSha,
    dashboardOrigin,
    specialists: [
      { agentId: 'security', status: 'completed' },
      { agentId: 'skipped-agent', status: 'skipped' },
      { agentId: 'perf', status: 'completed' },
    ],
  });
  const receipts = await creation.create();
  return { store, receipts };
}

describe('agent-check-progress', () => {
  it('advances an actual createPerAgentChecks receipt through in_progress and completed', async () => {
    const { store, receipts } = await createReceipts();
    expect(receipts.map((entry) => entry.agentId)).toEqual(['security', 'perf']);
    const receipt = receipts[0]!;

    const progress = createAgentCheckProgress(store.progressWriter, {
      enabled: true,
      runId,
      headSha,
      dashboardOrigin,
      specialist: { agentId: 'security', status: 'completed' },
      receipt,
      now: makeClock(),
    });

    expect(progress.status).toBe('queued');
    expect(progress.checkRunId).toBe(receipt.check.id);
    expect(progress.agentId).toBe('security');
    expect(progress.detailsUrl).toBe(detailsUrl);

    const started = await progress.start();
    expect(started).toEqual({
      id: receipt.check.id,
      name: `${AGGREGATE_CHECK_NAME} / security`,
      headSha,
      externalId: `run:${runId}:agent:security`,
      status: 'in_progress',
      conclusion: null,
      detailsUrl,
    });
    expect(Object.isFrozen(started)).toBe(true);
    expect(progress.status).toBe('in_progress');

    const completed = await progress.complete({
      conclusion: 'neutral',
      output: completedOutput,
    });
    expect(completed).toEqual({
      id: receipt.check.id,
      name: `${AGGREGATE_CHECK_NAME} / security`,
      headSha,
      externalId: `run:${runId}:agent:security`,
      status: 'completed',
      conclusion: 'neutral',
      detailsUrl,
    });
    expect(progress.status).toBe('completed');
    expect(store.gets).toEqual([receipt.check.id, receipt.check.id]);
    expect(store.updates).toEqual([
      {
        id: receipt.check.id,
        request: {
          status: 'in_progress',
          started_at: '2026-01-02T03:04:05.000Z',
          details_url: detailsUrl,
        },
      },
      {
        id: receipt.check.id,
        request: {
          status: 'completed',
          conclusion: 'neutral',
          completed_at: '2026-01-02T03:04:06.000Z',
          details_url: detailsUrl,
          output: completedOutput,
        },
      },
    ]);

    // Terminal state refuses further steps with no reads or writes.
    await expect(progress.start()).rejects.toThrow(CheckRunLifecycleError);
    await expect(
      progress.complete({ conclusion: 'success', output: completedOutput }),
    ).rejects.toThrow(CheckRunLifecycleError);
    expect(store.gets).toHaveLength(2);
    expect(store.updates).toHaveLength(2);
  });

  it('refuses disabled and non-completed specialists with no writer calls', async () => {
    const { store, receipts } = await createReceipts();
    const receipt = receipts[0]!;

    expect(() =>
      createAgentCheckProgress(store.progressWriter, {
        runId,
        headSha,
        dashboardOrigin,
        specialist: { agentId: 'security', status: 'completed' },
        receipt,
      }),
    ).toThrow(CheckRunLifecycleError);

    expect(() =>
      createAgentCheckProgress(store.progressWriter, {
        enabled: false,
        runId,
        headSha,
        dashboardOrigin,
        specialist: { agentId: 'security', status: 'completed' },
        receipt,
      }),
    ).toThrow(CheckRunLifecycleError);

    for (const status of ['skipped', 'failed', 'missing'] as const) {
      expect(() =>
        createAgentCheckProgress(store.progressWriter, {
          enabled: true,
          runId,
          headSha,
          dashboardOrigin,
          specialist: { agentId: 'security', status },
          receipt,
        }),
      ).toThrow(CheckRunLifecycleError);
    }

    expect(store.gets).toEqual([]);
    expect(store.updates).toEqual([]);
  });

  it('rejects swapped agent IDs on the receipt and on readback before any update', async () => {
    const { store, receipts } = await createReceipts();
    const securityReceipt = receipts[0]!;
    const perfReceipt = receipts[1]!;

    // Swapped receipt passed for security specialist.
    expect(() =>
      createAgentCheckProgress(store.progressWriter, {
        enabled: true,
        runId,
        headSha,
        dashboardOrigin,
        specialist: { agentId: 'security', status: 'completed' },
        receipt: perfReceipt,
      }),
    ).toThrow(CheckRunLifecycleError);

    // Swapped agent identity returned by readback.
    const swappedWriter = {
      async get() {
        return { ...perfReceipt.check, id: securityReceipt.check.id };
      },
      progressUpdateCalls: 0,
      async update(id: number, request: CheckRunUpdateRequest) {
        this.progressUpdateCalls += 1;
        return store.progressWriter.update(id, request);
      },
    };
    const progress = createAgentCheckProgress(swappedWriter, {
      enabled: true,
      runId,
      headSha,
      dashboardOrigin,
      specialist: { agentId: 'security', status: 'completed' },
      receipt: securityReceipt,
      now: makeClock(),
    });

    await expect(progress.start()).rejects.toMatchObject({ reason: 'response' });
    expect(swappedWriter.progressUpdateCalls).toBe(0);
    expect(progress.status).toBe('queued');
  });

  it('rejects a stale head on the receipt and on readback without updating', async () => {
    const { store, receipts } = await createReceipts();
    const receipt = receipts[0]!;

    expect(() =>
      createAgentCheckProgress(store.progressWriter, {
        enabled: true,
        runId,
        headSha: staleHeadSha,
        dashboardOrigin,
        specialist: { agentId: 'security', status: 'completed' },
        receipt,
      }),
    ).toThrow(CheckRunLifecycleError);

    const progress = createAgentCheckProgress(store.progressWriter, {
      enabled: true,
      runId,
      headSha,
      dashboardOrigin,
      specialist: { agentId: 'security', status: 'completed' },
      receipt,
      now: makeClock(),
    });

    store.records.set(receipt.check.id, { ...receipt.check, headSha: staleHeadSha });
    await expect(progress.start()).rejects.toMatchObject({ reason: 'response' });
    expect(store.updates).toEqual([]);
    expect(progress.status).toBe('queued');
  });

  it('rejects mismatched check ID, name or URL on readback before any update', async () => {
    const { store, receipts } = await createReceipts();
    const receipt = receipts[0]!;

    for (const override of [
      { id: receipt.check.id + 999 },
      { name: `${AGGREGATE_CHECK_NAME} / other` },
      { detailsUrl: `${dashboardOrigin}/dashboard/runs/other-run` },
    ]) {
      store.updates.length = 0;
      store.records.set(receipt.check.id, { ...receipt.check, ...override });
      const progress = createAgentCheckProgress(store.progressWriter, {
        enabled: true,
        runId,
        headSha,
        dashboardOrigin,
        specialist: { agentId: 'security', status: 'completed' },
        receipt,
        now: makeClock(),
      });
      await expect(progress.start()).rejects.toMatchObject({ reason: 'response' });
      expect(store.updates).toEqual([]);
    }
  });

  it('stops on a lost update response without automatically repeating the write', async () => {
    const { store, receipts } = await createReceipts();
    const receipt = receipts[0]!;
    const lost = new Error('network timeout after update dispatch');
    let updateCalls = 0;

    const writer = {
      get: store.progressWriter.get,
      async update(id: number, request: CheckRunUpdateRequest): Promise<CheckRunRecord> {
        updateCalls += 1;
        await store.progressWriter.update(id, request);
        throw lost;
      },
    };

    const progress = createAgentCheckProgress(writer, {
      enabled: true,
      runId,
      headSha,
      dashboardOrigin,
      specialist: { agentId: 'security', status: 'completed' },
      receipt,
      now: makeClock(),
    });

    await expect(progress.start()).rejects.toBe(lost);
    expect(updateCalls).toBe(1);
    expect(progress.status).toBe('update_uncertain');

    // Subsequent attempts are refused without any read or repeated write.
    const getsBefore = store.gets.length;
    await expect(progress.start()).rejects.toMatchObject({ reason: 'transition' });
    await expect(
      progress.complete({ conclusion: 'success', output: completedOutput }),
    ).rejects.toMatchObject({ reason: 'transition' });
    expect(updateCalls).toBe(1);
    expect(store.gets).toHaveLength(getsBefore);
  });

  it('stops on cancellation before update without marking the check uncertain', async () => {
    const { store, receipts } = await createReceipts();
    const receipt = receipts[0]!;
    const controller = new AbortController();
    const reason = new Error('cancelled before start update');
    controller.abort(reason);

    const progress = createAgentCheckProgress(store.progressWriter, {
      enabled: true,
      runId,
      headSha,
      dashboardOrigin,
      specialist: { agentId: 'security', status: 'completed' },
      receipt,
      now: makeClock(),
    });

    await expect(progress.start(controller.signal)).rejects.toBe(reason);
    expect(store.gets).toEqual([]);
    expect(store.updates).toEqual([]);
    expect(progress.status).toBe('queued');

    // Cancellation arriving during readback also prevents the update dispatch.
    const midController = new AbortController();
    const midReason = new Error('cancelled after readback');
    const cancellingWriter = {
      async get(id: number) {
        const record = await store.progressWriter.get(id);
        midController.abort(midReason);
        return record;
      },
      update: store.progressWriter.update,
    };
    const midProgress = createAgentCheckProgress(cancellingWriter, {
      enabled: true,
      runId,
      headSha,
      dashboardOrigin,
      specialist: { agentId: 'security', status: 'completed' },
      receipt,
      now: makeClock(),
    });

    await expect(midProgress.start(midController.signal)).rejects.toBe(midReason);
    expect(store.gets).toEqual([receipt.check.id]);
    expect(store.updates).toEqual([]);
    expect(midProgress.status).toBe('queued');
  });

  it('rejects skipping in_progress and invalid completion payloads without writes', async () => {
    const { store, receipts } = await createReceipts();
    const receipt = receipts[0]!;
    const progress = createAgentCheckProgress(store.progressWriter, {
      enabled: true,
      runId,
      headSha,
      dashboardOrigin,
      specialist: { agentId: 'security', status: 'completed' },
      receipt,
      now: makeClock(),
    });

    await expect(
      progress.complete({ conclusion: 'success', output: completedOutput }),
    ).rejects.toMatchObject({ reason: 'transition' });
    expect(store.gets).toEqual([]);
    expect(store.updates).toEqual([]);

    await progress.start();
    const getsAfterStart = store.gets.length;
    const updatesAfterStart = store.updates.length;

    await expect(
      progress.complete({
        conclusion: 'invalid' as 'success',
        output: completedOutput,
      }),
    ).rejects.toMatchObject({ reason: 'configuration' });

    await expect(
      progress.complete({
        conclusion: 'success',
        output: { ...completedOutput, summary: '' },
      }),
    ).rejects.toMatchObject({ reason: 'configuration' });

    expect(store.gets).toHaveLength(getsAfterStart);
    expect(store.updates).toHaveLength(updatesAfterStart);
    expect(progress.status).toBe('in_progress');
  });

  it('keeps the aggregate check gate independent of optional specialist progress', async () => {
    const { store, receipts } = await createReceipts();
    const receipt = receipts[0]!;

    const aggregateWriter = {
      async create(request: {
        name: typeof AGGREGATE_CHECK_NAME;
        head_sha: string;
        status: 'queued';
        external_id: string;
        details_url: string;
      }): Promise<CheckRunRecord> {
        const record: CheckRunRecord = {
          id: 1,
          name: request.name,
          headSha: request.head_sha,
          externalId: request.external_id,
          status: 'queued',
          conclusion: null,
          detailsUrl: request.details_url,
        };
        store.records.set(record.id, record);
        return { ...record };
      },
      get: store.progressWriter.get,
      update: store.progressWriter.update,
    };

    const aggregate = createAggregateCheckLifecycle(aggregateWriter, {
      runId,
      headSha,
      dashboardOrigin,
      now: makeClock(),
    });
    await aggregate.queue();
    await aggregate.start();
    await aggregate.complete({
      runId,
      check: {
        name: AGGREGATE_CHECK_NAME,
        head_sha: headSha,
        status: 'completed',
        conclusion: 'failure',
        output: {
          title: 'Aggregate gate failed',
          summary: 'A required specialist failed.',
          text: '',
        },
      },
    });

    // Optional specialist completes with success after aggregate already failed.
    const progress = createAgentCheckProgress(store.progressWriter, {
      enabled: true,
      runId,
      headSha,
      dashboardOrigin,
      specialist: { agentId: 'security', status: 'completed' },
      receipt,
      now: makeClock(),
    });
    await progress.start();
    const completedSpecialist = await progress.complete({
      conclusion: 'success',
      output: completedOutput,
    });

    expect(completedSpecialist.conclusion).toBe('success');
    expect(store.records.get(1)).toMatchObject({
      name: AGGREGATE_CHECK_NAME,
      externalId: `run:${runId}`,
      status: 'completed',
      conclusion: 'failure',
    });
  });
});
