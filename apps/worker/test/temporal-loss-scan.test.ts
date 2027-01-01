import { afterEach, describe, expect, it, vi } from 'vitest';
import { workflowHandoffDigest, workflowHandoffInput, type WorkflowHandoff } from '@ctr/queue';
import type { ReviewTransportStatus } from '@ctr/db';
import {
  createTemporalHandoffClient,
  type TemporalExecutionProof,
  type TemporalHandoffPort,
} from '../src/temporal-handoff.js';
import { reconcileReviewTransports } from '../src/review-transport-reconciler.js';

const NOW = Date.parse('2026-11-13T14:00:00.000Z');
const TEMPORAL_RUN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function makeHandoff(index: number, state: 'starting' | 'started' = 'started'): WorkflowHandoff {
  const suffix = index.toString(16).padStart(12, '0');
  const base = {
    referenceId: '11111111-1111-4111-8111-111111111111',
    tenantId: '22222222-2222-4222-8222-222222222222',
    runId: `00000000-0000-4000-8000-${suffix}`,
    snapshotId: '44444444-4444-4444-8444-444444444444',
    headSha: 'a'.repeat(40),
    contentHash: 'b'.repeat(64),
    repository: 'owned/repository',
    pullNumber: index + 1,
    workflowId: `ctr-queued-review-v1-00000000-0000-4000-8000-${suffix}`,
    namespace: 'ctr-reference',
    orchestratorQueue: 'reference-orchestration-v1',
    agentQueue: 'reference-agents-v1',
    state,
    attemptedAt: new Date(NOW).toISOString(),
  } as const;
  const inputDigest = workflowHandoffDigest(workflowHandoffInput(base));
  return { ...base, inputDigest, ...(state === 'started' ? { temporalRunId: TEMPORAL_RUN } : {}) };
}

function executionProof(value: WorkflowHandoff, running = true): TemporalExecutionProof {
  return {
    workflowId: value.workflowId,
    runId: value.temporalRunId ?? TEMPORAL_RUN,
    type: 'queuedReviewWorkflowV1',
    taskQueue: value.orchestratorQueue,
    inputDigest: value.inputDigest,
    memo: { ctr_contract_version: 'queued-mock-v1', ctr_input_sha256: value.inputDigest },
    ...(running ? { running: true as const } : {}),
  };
}

async function flush() {
  for (let i = 0; i < 40; i++) await Promise.resolve();
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Temporal worker loss scan across page boundaries', () => {
  it('wraps and resumes retained rows, reconciling only later verified terminal observations', async () => {
    vi.useFakeTimers();
    const rows = Array.from({ length: 53 }, (_, index) => makeHandoff(index));
    const seen = new Map<string, number>();
    const outcomes = new Map<string, ReviewTransportStatus>();
    const durableTransitions = new Map<string, number>();
    let terminalMode: 'initial' | 'verified' = 'initial';
    const port: TemporalHandoffPort = {
      namespace: 'ctr-reference',
      retentionSeconds: vi.fn(async () => 86_400),
      describe: vi.fn(async (workflowId: string, runId: string | undefined) => {
        const row = rows.find((candidate) => candidate.workflowId === workflowId);
        if (!row) return undefined;
        expect(runId).toBe(row.temporalRunId);
        const count = (seen.get(row.runId) ?? 0) + 1;
        seen.set(row.runId, count);
        if (row.runId === rows[0]!.runId && count === 1) throw new Error('service unavailable');
        if (row.runId === rows[1]!.runId && terminalMode === 'initial') return undefined;
        if (row.runId === rows[2]!.runId && terminalMode === 'initial')
          return { ...executionProof(row), inputDigest: '0'.repeat(64) };
        if (
          terminalMode === 'verified' &&
          (row.runId === rows[2]!.runId || row.runId === rows[3]!.runId)
        )
          return { ...executionProof(row, false), terminalStatus: 'TIMED_OUT' };
        return executionProof(row);
      }),
      start: vi.fn(async () => TEMPORAL_RUN),
      close: vi.fn(async () => {}),
    };
    const client = createTemporalHandoffClient(port, { now: () => NOW });
    const store = {
      candidates: vi.fn(async (after: string | undefined) =>
        rows.filter((row) => !after || row.runId > after).slice(0, 50),
      ),
      reconcile: vi.fn(async (row: WorkflowHandoff, status: ReviewTransportStatus) => {
        if (!outcomes.has(row.runId)) {
          outcomes.set(row.runId, status);
          durableTransitions.set(row.runId, (durableTransitions.get(row.runId) ?? 0) + 1);
        }
      }),
    };
    const stop = new AbortController();
    const scan = () =>
      reconcileReviewTransports(
        store,
        { terminalStatus: (row, signal) => client.terminalStatus(row, signal) },
        stop.signal,
      );
    const running = scan();
    await flush();
    expect(store.candidates.mock.calls[0]?.[0]).toBeUndefined();
    await vi.advanceTimersByTimeAsync(5_000);
    await flush();
    expect(store.candidates.mock.calls[1]?.[0]).toBe(rows[49]!.runId);
    expect(seen.has(rows[52]!.runId)).toBe(true);
    expect(outcomes.has(rows[3]!.runId)).toBe(false);
    expect(outcomes.has(rows[0]!.runId)).toBe(false);
    expect(outcomes.has(rows[1]!.runId)).toBe(false);
    expect(outcomes.has(rows[2]!.runId)).toBe(false);

    stop.abort();
    await running;
    const callsBeforeRestart = store.candidates.mock.calls.length;
    const restarted = new AbortController();
    terminalMode = 'verified';
    const restartedScan = reconcileReviewTransports(
      store,
      { terminalStatus: (row, signal) => client.terminalStatus(row, signal) },
      restarted.signal,
    );
    await flush();
    expect(store.candidates.mock.calls.length).toBeGreaterThan(callsBeforeRestart);
    expect(store.candidates.mock.calls[callsBeforeRestart]?.[0]).toBeUndefined();
    await vi.advanceTimersByTimeAsync(5_000);
    await flush();
    expect(outcomes.get(rows[2]!.runId)).toBe('timed_out');
    expect(outcomes.has(rows[0]!.runId)).toBe(false);
    expect(outcomes.has(rows[1]!.runId)).toBe(false);

    // A later verified observation is replayed on wraparound; the retained store applies it once.
    await vi.advanceTimersByTimeAsync(10_000);
    await flush();
    expect(store.candidates.mock.calls.some((call) => call[0] === rows[49]!.runId)).toBe(true);
    expect([...outcomes.values()].filter((status) => status === 'timed_out')).toHaveLength(2);
    expect(durableTransitions.get(rows[3]!.runId)).toBe(1);
    expect(port.start).not.toHaveBeenCalled();
    stop.abort();
    restarted.abort();
    await restartedScan;
    await client.close();
    expect(port.close).toHaveBeenCalledOnce();
  });
});
