import { readFileSync } from 'node:fs';
import { deserialize, serialize } from 'node:v8';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema, type WorkflowCompletionLedger } from '@ctr/core';
import { planFairDispatchBatch, type FairDispatchJob } from '@ctr/queue';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';

const document = WorkflowDocumentSchema.parse(
  JSON.parse(
    readFileSync(new URL('../../../docs/examples/workflow-fast-v1.json', import.meta.url), 'utf8'),
  ),
);
const digest = 'c'.repeat(64);
const copyOutput = (value: unknown): unknown => deserialize(serialize(value));
const event = { type: 'pull_request' as const, admitted: true as const };

interface Job extends FairDispatchJob {
  enqueuedAt: number;
  fail: boolean;
}

interface RecordResult {
  id: string;
  tenantId: string;
  endpointId: string;
  enqueuedAt: number;
  startedAt: number | null;
  firstReviewAt: number | null;
  status: 'queued' | 'completed' | 'failed';
}

const percentile = (values: number[], p: number): number | null => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil((p / 100) * sorted.length) - 1] ?? null;
};

describe('fair pinned workflow dispatch latency', () => {
  it('measures tenant first-review latency under endpoint contention and deterministic recovery', async () => {
    vi.useFakeTimers();
    const jobs: Job[] = [
      { id: 'a-1', tenantId: 'a', endpointId: 'shared', priority: 1, enqueuedAt: 0, fail: false },
      { id: 'a-2', tenantId: 'a', endpointId: 'shared', priority: 1, enqueuedAt: 0, fail: false },
      { id: 'b-1', tenantId: 'b', endpointId: 'secondary', priority: 1, enqueuedAt: 0, fail: true },
      {
        id: 'b-2',
        tenantId: 'b',
        endpointId: 'secondary',
        priority: 1,
        enqueuedAt: 0,
        fail: false,
      },
      { id: 'c-1', tenantId: 'c', endpointId: 'shared', priority: 1, enqueuedAt: 0, fail: false },
      {
        id: 'c-2',
        tenantId: 'c',
        endpointId: 'secondary',
        priority: 1,
        enqueuedAt: 0,
        fail: false,
      },
    ];
    const records = new Map<string, RecordResult>(
      jobs.map((job) => [
        job.id,
        {
          id: job.id,
          tenantId: job.tenantId,
          endpointId: job.endpointId,
          enqueuedAt: job.enqueuedAt,
          startedAt: null,
          firstReviewAt: null,
          status: 'queued' as const,
        },
      ]),
    );
    const active = new Map<string, Job>();
    const endpointCounts = new Map<string, number>();
    const completionOrder: string[] = [];
    let cursor: string | undefined;
    let peakGlobal = 0;
    const peakEndpoints = new Map<string, number>();
    let failed = 0;

    const runPinnedWorkflow = async (job: Job): Promise<void> => {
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
              await new Promise<void>((resolve) =>
                setTimeout(resolve, job.id === 'a-1' ? 30 : job.fail ? 8 : 6),
              );
              if (job.fail) throw new Error('synthetic endpoint failure');
              records.get(job.id)!.firstReviewAt = performance.now();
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

    const scheduled = new Promise<void>((resolve, reject) => {
      const pump = () => {
        try {
          const capacity = {
            global: { inFlight: active.size, limit: 2 },
            endpoints: new Map([
              ['shared', { inFlight: endpointCounts.get('shared') ?? 0, limit: 1 }],
              ['secondary', { inFlight: endpointCounts.get('secondary') ?? 0, limit: 1 }],
            ]),
          };
          const planned = planFairDispatchBatch(
            jobs.filter((job) => !active.has(job.id) && records.get(job.id)!.status === 'queued'),
            capacity,
            { cursor, maxJobs: 2 },
          );
          cursor = planned.cursor;
          for (const job of planned.jobs) {
            const record = records.get(job.id)!;
            record.startedAt = performance.now();
            active.set(job.id, job);
            endpointCounts.set(job.endpointId, (endpointCounts.get(job.endpointId) ?? 0) + 1);
            peakGlobal = Math.max(peakGlobal, active.size);
            peakEndpoints.set(
              job.endpointId,
              Math.max(peakEndpoints.get(job.endpointId) ?? 0, endpointCounts.get(job.endpointId)!),
            );
            void runPinnedWorkflow(job)
              .then(() => {
                record.status = 'completed';
                completionOrder.push(job.id);
                active.delete(job.id);
                endpointCounts.set(job.endpointId, endpointCounts.get(job.endpointId)! - 1);
                if (
                  [...records.values()].every((entry) => entry.status !== 'queued') &&
                  active.size === 0
                )
                  resolve();
                else pump();
              })
              .catch(() => {
                record.status = 'failed';
                failed += 1;
                completionOrder.push(job.id);
                active.delete(job.id);
                endpointCounts.set(job.endpointId, endpointCounts.get(job.endpointId)! - 1);
                if (
                  [...records.values()].every((entry) => entry.status !== 'queued') &&
                  active.size === 0
                )
                  resolve();
                else pump();
              });
          }
        } catch (error) {
          reject(error);
        }
      };
      pump();
    });
    await vi.runAllTimersAsync();
    await scheduled;

    const perTenant = Object.fromEntries(
      [...new Set(jobs.map(({ tenantId }) => tenantId))].map((tenantId) => {
        const latencies = [...records.values()]
          .filter((record) => record.tenantId === tenantId && record.firstReviewAt !== null)
          .map((record) => record.firstReviewAt! - record.enqueuedAt);
        return [
          tenantId,
          {
            count: latencies.length,
            p50: percentile(latencies, 50),
            p95: percentile(latencies, 95),
          },
        ];
      }),
    );
    const report = {
      perTenant,
      unfinished: [...records.values()].filter((record) => record.status === 'queued').length,
      failed,
      peakGlobal,
      peakEndpoints: Object.fromEntries(peakEndpoints),
      cursor,
      completionOrder,
    };

    expect(report.perTenant).toEqual({
      a: { count: 2, p50: 30, p95: 42 },
      b: { count: 1, p50: 20, p95: 20 },
      c: { count: 2, p50: 14, p95: 36 },
    });
    expect(report.failed).toBe(1);
    expect(report.unfinished).toBe(0);
    expect(report.peakGlobal).toBe(2);
    expect(report.peakEndpoints).toEqual({ shared: 1, secondary: 1 });
    expect(report.cursor).toBeDefined();
    expect(report.completionOrder).toContain('b-1');
    expect(records.get('a-2')!.startedAt).toBeGreaterThanOrEqual(30);
  });
});
