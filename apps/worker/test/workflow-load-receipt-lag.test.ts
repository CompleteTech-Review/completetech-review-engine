import { readFileSync } from 'node:fs';
import { deserialize, serialize } from 'node:v8';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema, type WorkflowCompletionLedger } from '@ctr/core';
import { summarizeFirstReviewCohort, type FirstReviewUnit } from '@ctr/observability';
import { planFairDispatchBatch, type FairDispatchJob } from '@ctr/queue';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';

const document = WorkflowDocumentSchema.parse(
  JSON.parse(
    readFileSync(new URL('../../../docs/examples/workflow-fast-v1.json', import.meta.url), 'utf8'),
  ),
);
const digest = 'd'.repeat(64);
const copyOutput = (value: unknown): unknown => deserialize(serialize(value));
const event = { type: 'pull_request' as const, admitted: true as const };

const WINDOW = { startMs: 0, endMs: 100, asOfMs: 100, deadlineMs: 40 };

interface WorkloadJob extends FairDispatchJob {
  admittedAtMs: number;
  execMs: number;
  fail: boolean;
  /** Extra offsets after mock review completion plus the scenario receipt lag. Empty means no receipt. */
  receiptOffsetsMs: readonly number[];
}

interface ScenarioConfig {
  globalLimit: number;
  sharedLimit: number;
  secondaryLimit: number;
  receiptLagMs: number;
}

interface JobRecord {
  id: string;
  tenantId: string;
  endpointId: string;
  admittedAtMs: number;
  admitted: boolean;
  startedAtMs: number | null;
  mockCompletedAtMs: number | null;
  failedAtMs: number | null;
  receiptTimesMs: number[];
  status: 'waiting' | 'queued' | 'running' | 'completed' | 'failed';
}

const percentile = (values: number[], p: number): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil((p / 100) * sorted.length) - 1] ?? null;
};

const WORKLOAD: readonly WorkloadJob[] = [
  {
    id: 'a-1',
    tenantId: 'a',
    endpointId: 'shared',
    priority: 1,
    admittedAtMs: 0,
    execMs: 20,
    fail: false,
    receiptOffsetsMs: [0, 0, 15], // duplicate earliest receipt and a later retry
  },
  {
    id: 'a-2',
    tenantId: 'a',
    endpointId: 'shared',
    priority: 1,
    admittedAtMs: 0,
    execMs: 10,
    fail: false,
    receiptOffsetsMs: [0],
  },
  {
    id: 'b-1',
    tenantId: 'b',
    endpointId: 'shared',
    priority: 1,
    admittedAtMs: 0,
    execMs: 10,
    fail: false,
    receiptOffsetsMs: [0],
  },
  {
    id: 'b-2',
    tenantId: 'b',
    endpointId: 'secondary',
    priority: 1,
    admittedAtMs: 0,
    execMs: 15,
    fail: true,
    receiptOffsetsMs: [], // failed work emits no receipt
  },
  {
    id: 'c-1',
    tenantId: 'c',
    endpointId: 'shared',
    priority: 1,
    admittedAtMs: 0,
    execMs: 10,
    fail: false,
    receiptOffsetsMs: [0],
  },
  {
    id: 'c-2',
    tenantId: 'c',
    endpointId: 'secondary',
    priority: 1,
    admittedAtMs: 0,
    execMs: 10,
    fail: false,
    receiptOffsetsMs: [], // completed mock review with no synthetic receipt
  },
  {
    id: 'd-1',
    tenantId: 'd',
    endpointId: 'secondary',
    priority: 1,
    admittedAtMs: 90,
    execMs: 20,
    fail: false,
    receiptOffsetsMs: [0], // finishes after asOfMs=100, still pending at cutoff
  },
];

async function runScenario(config: ScenarioConfig) {
  vi.useFakeTimers();
  vi.setSystemTime(0);

  const records = new Map<string, JobRecord>(
    WORKLOAD.map((job) => [
      job.id,
      {
        id: job.id,
        tenantId: job.tenantId,
        endpointId: job.endpointId,
        admittedAtMs: job.admittedAtMs,
        admitted: false,
        startedAtMs: null,
        mockCompletedAtMs: null,
        failedAtMs: null,
        receiptTimesMs: [],
        status: 'waiting',
      },
    ]),
  );

  const active = new Map<string, WorkloadJob>();
  const endpointCounts = new Map<string, number>();
  let cursor: string | undefined;
  let peakGlobal = 0;
  const peakEndpoints: Record<string, number> = { shared: 0, secondary: 0 };
  let pendingReceipts = 0;

  const maybeFinish = (resolve: () => void) => {
    const allWorkDone = [...records.values()].every(
      (entry) => entry.status === 'completed' || entry.status === 'failed',
    );
    if (allWorkDone && active.size === 0 && pendingReceipts === 0) resolve();
  };

  const scheduleSyntheticReceipts = (job: WorkloadJob, resolve: () => void) => {
    const record = records.get(job.id)!;
    for (const offsetMs of job.receiptOffsetsMs) {
      pendingReceipts += 1;
      setTimeout(() => {
        record.receiptTimesMs.push(Date.now());
        pendingReceipts -= 1;
        maybeFinish(resolve);
      }, config.receiptLagMs + offsetMs);
    }
  };

  const runPinnedWorkflow = async (job: WorkloadJob): Promise<void> => {
    const ledger: WorkflowCompletionLedger = {
      key: document.key,
      version: document.version,
      contentDigest: digest,
      records: [],
    };
    const outputs: Record<string, unknown> = {};
    const nodeIds = ['start', 'route', 'targeted-review', 'finish'];
    for (const nodeId of nodeIds) {
      const result = await dispatchWorkflowNode({
        document,
        contentDigest: digest,
        ledger,
        nodeId,
        event,
        outputs,
        copyOutput,
        router: () => ({ target: 'mock-specialist' }),
        handlers: {
          specialist_agent: async () => {
            await new Promise<void>((resolve) => setTimeout(resolve, job.execMs));
            if (job.fail) throw new Error('synthetic endpoint failure');
            records.get(job.id)!.mockCompletedAtMs = Date.now();
            return { findings: [], mock: true };
          },
          finish: () => ({ done: true }),
        },
      });
      if (result.kind !== 'executed' || result.outcome !== 'succeeded') {
        throw new Error(`Pinned Fast node ${nodeId} failed for ${job.id}`);
      }
      ledger.records.push(result.record);
      outputs[nodeId] = result.output;
    }
  };

  const finished = new Promise<void>((resolve, reject) => {
    const pump = () => {
      try {
        const queued = WORKLOAD.filter((job) => records.get(job.id)!.status === 'queued');
        const capacity = {
          global: { inFlight: active.size, limit: config.globalLimit },
          endpoints: new Map([
            ['shared', { inFlight: endpointCounts.get('shared') ?? 0, limit: config.sharedLimit }],
            [
              'secondary',
              { inFlight: endpointCounts.get('secondary') ?? 0, limit: config.secondaryLimit },
            ],
          ]),
        };
        const planned = planFairDispatchBatch(queued, capacity, {
          cursor,
          maxJobs: config.globalLimit,
        });
        cursor = planned.cursor;
        for (const job of planned.jobs) {
          const record = records.get(job.id)!;
          record.status = 'running';
          record.startedAtMs = Date.now();
          active.set(job.id, job);
          const nextEndpointCount = (endpointCounts.get(job.endpointId) ?? 0) + 1;
          endpointCounts.set(job.endpointId, nextEndpointCount);
          peakGlobal = Math.max(peakGlobal, active.size);
          peakEndpoints[job.endpointId] = Math.max(
            peakEndpoints[job.endpointId] ?? 0,
            nextEndpointCount,
          );
          void runPinnedWorkflow(job)
            .then(() => {
              record.status = 'completed';
              active.delete(job.id);
              endpointCounts.set(job.endpointId, endpointCounts.get(job.endpointId)! - 1);
              scheduleSyntheticReceipts(job, resolve);
              pump();
              maybeFinish(resolve);
            })
            .catch(() => {
              record.status = 'failed';
              record.failedAtMs = Date.now();
              active.delete(job.id);
              endpointCounts.set(job.endpointId, endpointCounts.get(job.endpointId)! - 1);
              pump();
              maybeFinish(resolve);
            });
        }
      } catch (error) {
        reject(error);
      }
    };

    for (const job of WORKLOAD) {
      const admit = () => {
        const record = records.get(job.id)!;
        record.admitted = true;
        record.status = 'queued';
        pump();
      };
      if (job.admittedAtMs === 0) admit();
      else setTimeout(admit, job.admittedAtMs);
    }
  });

  await vi.runAllTimersAsync();
  await finished;

  const allRecords = [...records.values()];
  const cohortUnits: FirstReviewUnit[] = allRecords.map((record) => ({
    id: record.id,
    admittedAtMs: record.admittedAtMs,
    receiptTimesMs: record.receiptTimesMs,
    failedAtMs: record.failedAtMs,
  }));
  const cohort = summarizeFirstReviewCohort(cohortUnits, WINDOW);

  const queueDelaysMs = allRecords.map((record) => record.startedAtMs! - record.admittedAtMs);
  const completedBeforeCutoff = allRecords.filter(
    (record) => record.mockCompletedAtMs !== null && record.mockCompletedAtMs <= WINDOW.asOfMs,
  );
  const mockExecDurationsMs = completedBeforeCutoff.map(
    (record) => record.mockCompletedAtMs! - record.startedAtMs!,
  );
  const admissionToMockMs = completedBeforeCutoff.map(
    (record) => record.mockCompletedAtMs! - record.admittedAtMs,
  );
  const receiptLagsMs = allRecords.flatMap((record) => {
    if (record.mockCompletedAtMs === null) return [];
    const observed = record.receiptTimesMs.filter((time) => time <= WINDOW.asOfMs);
    if (observed.length === 0) return [];
    const earliest = observed.reduce((min, time) => Math.min(min, time));
    return [earliest - record.mockCompletedAtMs];
  });

  const outstandingAtCutoff = {
    inFlight: allRecords.filter(
      (record) =>
        record.startedAtMs !== null &&
        record.startedAtMs <= WINDOW.asOfMs &&
        (record.mockCompletedAtMs === null || record.mockCompletedAtMs > WINDOW.asOfMs) &&
        (record.failedAtMs === null || record.failedAtMs > WINDOW.asOfMs),
    ).length,
    queued: allRecords.filter(
      (record) =>
        record.admittedAtMs <= WINDOW.asOfMs &&
        (record.startedAtMs === null || record.startedAtMs > WINDOW.asOfMs),
    ).length,
    awaitingReceipt: allRecords.filter(
      (record) =>
        record.mockCompletedAtMs !== null &&
        record.mockCompletedAtMs <= WINDOW.asOfMs &&
        !record.receiptTimesMs.some((time) => time <= WINDOW.asOfMs),
    ).length,
  };

  return {
    records: Object.fromEntries(allRecords.map((record) => [record.id, record])),
    queueDelay: {
      p50Ms: percentile(queueDelaysMs, 50),
      p95Ms: percentile(queueDelaysMs, 95),
    },
    mockExec: {
      count: mockExecDurationsMs.length,
      p50Ms: percentile(mockExecDurationsMs, 50),
      p95Ms: percentile(mockExecDurationsMs, 95),
    },
    admissionToMock: {
      count: admissionToMockMs.length,
      p50Ms: percentile(admissionToMockMs, 50),
      p95Ms: percentile(admissionToMockMs, 95),
    },
    receiptLagMs: receiptLagsMs,
    cohort,
    outstandingAtCutoff,
    peakGlobal,
    peakEndpoints,
  };
}

describe('bounded workflow load with separated receipt lag', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('distinguishes constrained dispatch queueing from delayed synthetic receipt delivery', async () => {
    const dispatchConstrained = await runScenario({
      globalLimit: 2,
      sharedLimit: 1,
      secondaryLimit: 1,
      receiptLagMs: 0,
    });
    const receiptDelayed = await runScenario({
      globalLimit: 6,
      sharedLimit: 4,
      secondaryLimit: 2,
      receiptLagMs: 30,
    });

    // Scenario A: constrained shared slot drives queue delay; receipt lag is 0 ms.
    expect(dispatchConstrained.queueDelay).toEqual({ p50Ms: 15, p95Ms: 40 });
    expect(dispatchConstrained.mockExec).toEqual({ count: 5, p50Ms: 10, p95Ms: 20 });
    expect(dispatchConstrained.admissionToMock).toEqual({ count: 5, p50Ms: 30, p95Ms: 50 });
    expect(dispatchConstrained.receiptLagMs).toEqual([0, 0, 0, 0]);
    expect(dispatchConstrained.cohort).toEqual({
      size: 7,
      completed: 4,
      pending: 2,
      failed: 1,
      late: 3,
      p50Ms: 30,
      p95Ms: 50,
    });
    expect(dispatchConstrained.outstandingAtCutoff).toEqual({
      inFlight: 1,
      queued: 0,
      awaitingReceipt: 1,
    });
    expect(dispatchConstrained.peakGlobal).toBe(2);
    expect(dispatchConstrained.peakEndpoints).toEqual({ shared: 1, secondary: 1 });

    // Duplicate receipts on a-1 are deduplicated to earliest receipt (20 ms).
    expect(dispatchConstrained.records['a-1']!.receiptTimesMs).toEqual([20, 20, 35]);
    // b-1 meets the 40 ms deadline exactly and is not counted as late.
    expect(dispatchConstrained.records['b-1']!.receiptTimesMs).toEqual([40]);
    // c-1 exceeds the 40 ms deadline (50 ms) and is counted as late.
    expect(dispatchConstrained.records['c-1']!.receiptTimesMs).toEqual([50]);
    // c-2 finished mock execution with no receipt; d-1 is still running at cutoff.
    expect(dispatchConstrained.records['c-2']!.mockCompletedAtMs).toBe(25);
    expect(dispatchConstrained.records['c-2']!.receiptTimesMs).toEqual([]);
    expect(dispatchConstrained.records['d-1']!.mockCompletedAtMs).toBe(110);

    // Scenario B: ample dispatch slots eliminate queue delay; +30 ms receipt lag drives cohort latency.
    expect(receiptDelayed.queueDelay).toEqual({ p50Ms: 0, p95Ms: 0 });
    expect(receiptDelayed.mockExec).toEqual({ count: 5, p50Ms: 10, p95Ms: 20 });
    expect(receiptDelayed.admissionToMock).toEqual({ count: 5, p50Ms: 10, p95Ms: 20 });
    expect(receiptDelayed.receiptLagMs).toEqual([30, 30, 30, 30]);
    expect(receiptDelayed.cohort).toEqual({
      size: 7,
      completed: 4,
      pending: 2,
      failed: 1,
      late: 3,
      p50Ms: 40,
      p95Ms: 50,
    });
    expect(receiptDelayed.outstandingAtCutoff).toEqual({
      inFlight: 1,
      queued: 0,
      awaitingReceipt: 1,
    });
    expect(receiptDelayed.peakGlobal).toBe(6);
    expect(receiptDelayed.peakEndpoints).toEqual({ shared: 4, secondary: 2 });

    // Duplicate receipts on a-1 are deduplicated to earliest receipt (50 ms, late).
    expect(receiptDelayed.records['a-1']!.receiptTimesMs).toEqual([50, 50, 65]);
    // a-2, b-1, and c-1 all finish at the exact inclusive 40 ms deadline.
    expect(receiptDelayed.records['a-2']!.receiptTimesMs).toEqual([40]);
    expect(receiptDelayed.records['b-1']!.receiptTimesMs).toEqual([40]);
    expect(receiptDelayed.records['c-1']!.receiptTimesMs).toEqual([40]);
    // c-2 finished mock execution with no receipt; d-1 finishes after cutoff.
    expect(receiptDelayed.records['c-2']!.mockCompletedAtMs).toBe(10);
    expect(receiptDelayed.records['c-2']!.receiptTimesMs).toEqual([]);
    expect(receiptDelayed.records['d-1']!.mockCompletedAtMs).toBe(110);
  });
});
