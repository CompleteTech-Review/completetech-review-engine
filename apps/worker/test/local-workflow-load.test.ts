import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { deserialize, serialize } from 'node:v8';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  replayWorkflowGraph,
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
  type WorkflowDocument,
} from '@ctr/core';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';

const MAX_RUNS = 500;
const MAX_CONCURRENCY = 64;
const MAX_HANDLER_DELAY_MS = 500;
const MOCK_REVIEW_NODE_ID = 'targeted-review';

const fixtureDocument = WorkflowDocumentSchema.parse(
  JSON.parse(
    readFileSync(new URL('../../../docs/examples/workflow-fast-v1.json', import.meta.url), 'utf8'),
  ),
);
const fixtureDigest = createHash('sha256').update(JSON.stringify(fixtureDocument)).digest('hex');

const admittedEvent = { type: 'pull_request' as const, admitted: true as const };

// Copy typed array bytes into independent storage and reject SharedArrayBuffers.
const copyFixtureOutput = (value: unknown): unknown => deserialize(serialize(value));

export interface LatencySummary {
  count: number;
  min: number | null;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  max: number | null;
}

export interface RunTimingRecord {
  runId: string;
  runIndex: number;
  enqueuedAt: number;
  startedAt: number | null;
  firstCompletedMockReviewAt: number | null;
  finishedAt: number | null;
  waitMs: number | null;
  executionMs: number | null;
  totalMs: number | null;
  status: 'completed' | 'failed' | 'outstanding';
  failedNodeId: string | null;
  preventedNodeIds: string[];
  ledger: WorkflowCompletionLedger;
}

export interface LoadSnapshot {
  inFlight: number;
  peakInFlight: number;
  completed: number;
  failed: number;
  outstanding: number;
}

export interface LoadExerciseReport {
  syntheticOnly: true;
  productionSloCompliance: false;
  workflowKey: string;
  workflowVersion: number;
  contentDigest: string;
  runCount: number;
  requestedConcurrency: number;
  achievedConcurrency: number;
  completed: number;
  failed: number;
  outstanding: number;
  inFlight: number;
  mockReviewCohortSize: number;
  elapsedMs: number;
  waitMs: LatencySummary;
  executionMs: LatencySummary;
  totalMs: LatencySummary;
  runs: RunTimingRecord[];
}

export interface LoadExerciseOptions {
  document?: WorkflowDocument;
  contentDigest?: string;
  runCount: number;
  concurrency: number;
  now?: () => number;
  signal?: AbortSignal | undefined;
  routeHandler?:
    | ((ctx: {
        runId: string;
        runIndex: number;
        preset: string;
        dependencies: Readonly<Record<string, unknown>>;
        signal?: AbortSignal | undefined;
      }) => unknown | Promise<unknown>)
    | undefined;
  reviewHandler?:
    | ((ctx: {
        runId: string;
        runIndex: number;
        dependencies: Readonly<Record<string, unknown>>;
        signal?: AbortSignal | undefined;
      }) => unknown | Promise<unknown>)
    | undefined;
  finishHandler?:
    | ((ctx: {
        runId: string;
        runIndex: number;
        dependencies: Readonly<Record<string, unknown>>;
        signal?: AbortSignal | undefined;
      }) => unknown | Promise<unknown>)
    | undefined;
  onProgress?: (snapshot: LoadSnapshot) => void;
}

function assertPositiveBoundedInt(name: string, value: number, max: number): number {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new RangeError(`${name} must be an integer between 1 and ${max}`);
  }
  return value;
}

function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? null;
}

function summarizeLatencies(values: readonly number[]): LatencySummary {
  if (values.length === 0) {
    return { count: 0, min: null, p50: null, p95: null, p99: null, max: null };
  }
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: sorted.length,
    min: sorted[0] ?? null,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted[sorted.length - 1] ?? null,
  };
}

function createAbortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  const error = new Error('Load exercise aborted');
  error.name = 'AbortError';
  return error;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return signal?.aborted ? Promise.reject(createAbortError(signal)) : Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError(signal));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(createAbortError(signal!));
    };
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function parseBoundedEnvInt(
  name: string,
  fallback: number,
  max: number,
  allowZero = false,
): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number(raw);
  const min = allowZero ? 0 : 1;
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new RangeError(`${name} must be an integer between ${min} and ${max}`);
  }
  return parsed;
}

async function executePinnedRun(
  options: {
    document: WorkflowDocument;
    contentDigest: string;
    runId: string;
    runIndex: number;
    now: () => number;
    signal?: AbortSignal | undefined;
    routeHandler?: LoadExerciseOptions['routeHandler'] | undefined;
    reviewHandler?: LoadExerciseOptions['reviewHandler'] | undefined;
    finishHandler?: LoadExerciseOptions['finishHandler'] | undefined;
  },
  record: RunTimingRecord,
): Promise<void> {
  const { document, contentDigest, runId, runIndex, now, signal } = options;
  const outputs: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  const ledger = record.ledger;

  record.startedAt = now();
  record.waitMs = record.startedAt - record.enqueuedAt;

  while (true) {
    if (signal?.aborted) {
      record.status = 'outstanding';
      record.finishedAt = now();
      return;
    }

    const replay = replayWorkflowGraph(document, contentDigest, ledger);
    if (replay.ready.length === 0) {
      record.preventedNodeIds = [...replay.prevented];
      const failedRecord = ledger.records.find((entry) => entry.status === 'failed');
      if (failedRecord || replay.prevented.length > 0 || replay.waiting.length > 0) {
        record.status = 'failed';
        record.failedNodeId = failedRecord?.nodeId ?? null;
      } else {
        record.status = 'completed';
      }
      record.finishedAt = now();
      if (record.firstCompletedMockReviewAt !== null) {
        record.executionMs = record.firstCompletedMockReviewAt - record.startedAt;
        record.totalMs = record.firstCompletedMockReviewAt - record.enqueuedAt;
      }
      return;
    }

    const nextNodeId = replay.ready[0]!;
    const result = await dispatchWorkflowNode({
      document,
      contentDigest,
      ledger,
      nodeId: nextNodeId,
      event: admittedEvent,
      outputs,
      copyOutput: copyFixtureOutput,
      router: ({ preset, dependencies }) => {
        if (options.routeHandler) {
          return options.routeHandler({ runId, runIndex, preset, dependencies, signal });
        }
        return { runId, preset, target: 'mock-small' };
      },
      handlers: {
        specialist_agent: ({ dependencies }) => {
          if (options.reviewHandler) {
            return options.reviewHandler({ runId, runIndex, dependencies, signal });
          }
          return { runId, findings: [], mock: true };
        },
        finish: ({ dependencies }) => {
          if (options.finishHandler) {
            return options.finishHandler({ runId, runIndex, dependencies, signal });
          }
          return { runId, done: true };
        },
      },
    });

    if (signal?.aborted) {
      record.status = 'outstanding';
      record.finishedAt = now();
      return;
    }

    if (result.kind === 'unavailable') {
      record.status = 'failed';
      record.failedNodeId = nextNodeId;
      record.finishedAt = now();
      return;
    }

    if (result.kind === 'already_completed') {
      continue;
    }

    ledger.records.push(result.record);
    if (result.outcome === 'succeeded') {
      outputs[nextNodeId] = result.output;
      if (nextNodeId === MOCK_REVIEW_NODE_ID && record.firstCompletedMockReviewAt === null) {
        record.firstCompletedMockReviewAt = now();
      }
    }
  }
}

export async function runLocalWorkflowLoadExercise(
  options: LoadExerciseOptions,
): Promise<LoadExerciseReport> {
  const runCount = assertPositiveBoundedInt('runCount', options.runCount, MAX_RUNS);
  const concurrency = assertPositiveBoundedInt('concurrency', options.concurrency, MAX_CONCURRENCY);
  const document = WorkflowDocumentSchema.parse(options.document ?? fixtureDocument);
  const contentDigest = options.contentDigest ?? fixtureDigest;
  const now = options.now ?? (() => performance.now());
  const signal = options.signal;

  const startClock = now();
  const runs: RunTimingRecord[] = Array.from({ length: runCount }, (_, runIndex) => ({
    runId: `mock-run-${runIndex}`,
    runIndex,
    enqueuedAt: now(),
    startedAt: null,
    firstCompletedMockReviewAt: null,
    finishedAt: null,
    waitMs: null,
    executionMs: null,
    totalMs: null,
    status: 'outstanding',
    failedNodeId: null,
    preventedNodeIds: [],
    ledger: {
      key: document.key,
      version: document.version,
      contentDigest,
      records: [],
    },
  }));

  let nextIndex = 0;
  let inFlight = 0;
  let peakInFlight = 0;
  let completed = 0;
  let failed = 0;

  const emitProgress = () => {
    options.onProgress?.({
      inFlight,
      peakInFlight,
      completed,
      failed,
      outstanding: runCount - completed - failed,
    });
  };

  const workerCount = Math.min(concurrency, runCount);
  const workerLoop = async (): Promise<void> => {
    while (true) {
      if (signal?.aborted) return;
      const idx = nextIndex;
      if (idx >= runCount) return;
      nextIndex += 1;

      const record = runs[idx]!;
      inFlight += 1;
      if (inFlight > peakInFlight) peakInFlight = inFlight;
      emitProgress();

      try {
        await executePinnedRun(
          {
            document,
            contentDigest,
            runId: record.runId,
            runIndex: record.runIndex,
            now,
            signal,
            routeHandler: options.routeHandler,
            reviewHandler: options.reviewHandler,
            finishHandler: options.finishHandler,
          },
          record,
        );
      } finally {
        inFlight -= 1;
        if (record.status === 'completed') completed += 1;
        else if (record.status === 'failed') failed += 1;
        emitProgress();
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => workerLoop()));

  const endClock = now();
  const waitValues = runs.flatMap((run) => (run.waitMs === null ? [] : [run.waitMs]));
  const executionValues = runs.flatMap((run) =>
    run.executionMs === null ? [] : [run.executionMs],
  );
  const totalValues = runs.flatMap((run) => (run.totalMs === null ? [] : [run.totalMs]));

  return {
    syntheticOnly: true,
    productionSloCompliance: false,
    workflowKey: document.key,
    workflowVersion: document.version,
    contentDigest,
    runCount,
    requestedConcurrency: concurrency,
    achievedConcurrency: peakInFlight,
    completed,
    failed,
    outstanding: runCount - completed - failed,
    inFlight,
    mockReviewCohortSize: executionValues.length,
    elapsedMs: endClock - startClock,
    waitMs: summarizeLatencies(waitValues),
    executionMs: summarizeLatencies(executionValues),
    totalMs: summarizeLatencies(totalValues),
    runs,
  };
}

function createDeferred() {
  let resolve!: (value: unknown) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<unknown>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flushMicrotasks = async () => {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
  }
};

afterEach(() => {
  vi.useRealTimers();
});

describe('local workflow load accounting', () => {
  it('rejects out-of-bounds runCount and concurrency without invoking handlers', async () => {
    const routeHandler = vi.fn();
    const reviewHandler = vi.fn();
    for (const bad of [
      { runCount: 0, concurrency: 1 },
      { runCount: 1, concurrency: 0 },
      { runCount: 1.5, concurrency: 1 },
      { runCount: 1, concurrency: 1.5 },
      { runCount: MAX_RUNS + 1, concurrency: 1 },
      { runCount: 1, concurrency: MAX_CONCURRENCY + 1 },
    ]) {
      await expect(
        runLocalWorkflowLoadExercise({ ...bad, routeHandler, reviewHandler }),
      ).rejects.toThrow(RangeError);
    }
    expect(routeHandler).not.toHaveBeenCalled();
    expect(reviewHandler).not.toHaveBeenCalled();
  });

  it('separates enqueue, start and first completed mock review times with a controlled clock', async () => {
    let clock = 1000;
    const now = () => clock;
    const gate0 = createDeferred();
    const gate1 = createDeferred();
    const gate2 = createDeferred();
    const gates = [gate0, gate1, gate2];

    const exercise = runLocalWorkflowLoadExercise({
      runCount: 3,
      concurrency: 2,
      now,
      reviewHandler: ({ runIndex }) => gates[runIndex]!.promise,
    });

    await flushMicrotasks();
    // Run 0 and run 1 are in flight at t=1000. Complete run 0 at t=1010.
    clock = 1010;
    gate0.resolve({ ok: true });
    await flushMicrotasks();
    // Run 2 started at t=1010 (waitMs = 10). Complete run 1 at t=1030.
    clock = 1030;
    gate1.resolve({ ok: true });
    await flushMicrotasks();
    // Complete run 2 at t=1060 (executionMs = 50, totalMs = 60).
    clock = 1060;
    gate2.resolve({ ok: true });

    const report = await exercise;
    expect(report.syntheticOnly).toBe(true);
    expect(report.productionSloCompliance).toBe(false);
    expect(report.achievedConcurrency).toBe(2);
    expect(report.completed).toBe(3);
    expect(report.failed).toBe(0);
    expect(report.outstanding).toBe(0);
    expect(report.inFlight).toBe(0);
    expect(report.mockReviewCohortSize).toBe(3);

    expect(report.runs.map((r) => [r.waitMs, r.executionMs, r.totalMs])).toEqual([
      [0, 10, 10],
      [0, 30, 30],
      [10, 50, 60],
    ]);
    expect(report.waitMs).toEqual({ count: 3, min: 0, p50: 0, p95: 10, p99: 10, max: 10 });
    expect(report.executionMs).toEqual({ count: 3, min: 10, p50: 30, p95: 50, p99: 50, max: 50 });
    expect(report.totalMs).toEqual({ count: 3, min: 10, p50: 30, p95: 60, p99: 60, max: 60 });
  });

  it('bounds in-flight work and reports outstanding runs while handlers are delayed', async () => {
    const gates = Array.from({ length: 5 }, () => createDeferred());
    const started: number[] = [];
    const snapshots: LoadSnapshot[] = [];

    const exercise = runLocalWorkflowLoadExercise({
      runCount: 5,
      concurrency: 2,
      reviewHandler: ({ runIndex }) => {
        started.push(runIndex);
        return gates[runIndex]!.promise;
      },
      onProgress: (snapshot) => snapshots.push(snapshot),
    });

    await flushMicrotasks();
    expect(started).toEqual([0, 1]);
    expect(snapshots.at(-1)).toEqual({
      inFlight: 2,
      peakInFlight: 2,
      completed: 0,
      failed: 0,
      outstanding: 5,
    });

    gates[0]!.resolve({ ok: true });
    await flushMicrotasks();
    expect(started).toEqual([0, 1, 2]);
    expect(snapshots.at(-1)?.peakInFlight).toBe(2);
    expect(snapshots.at(-1)?.outstanding).toBe(4);

    for (let i = 1; i < gates.length; i += 1) {
      gates[i]!.resolve({ ok: true });
      await flushMicrotasks();
    }

    const report = await exercise;
    expect(report.achievedConcurrency).toBe(2);
    expect(report.completed).toBe(5);
    expect(report.failed).toBe(0);
    expect(report.outstanding).toBe(0);
    expect(report.inFlight).toBe(0);
    expect(Math.max(...snapshots.map((s) => s.inFlight))).toBe(2);
  });

  it('records failed handlers, prevents descendants and excludes failed runs from mock review latency', async () => {
    let clock = 0;
    const report = await runLocalWorkflowLoadExercise({
      runCount: 3,
      concurrency: 2,
      now: () => {
        clock += 5;
        return clock;
      },
      reviewHandler: ({ runIndex }) => {
        if (runIndex === 1) throw new Error('synthetic-failure');
        return { runIndex, ok: true };
      },
    });

    expect(report.completed).toBe(2);
    expect(report.failed).toBe(1);
    expect(report.outstanding).toBe(0);
    expect(report.mockReviewCohortSize).toBe(2);

    const failedRun = report.runs[1]!;
    expect(failedRun.status).toBe('failed');
    expect(failedRun.failedNodeId).toBe(MOCK_REVIEW_NODE_ID);
    expect(failedRun.firstCompletedMockReviewAt).toBeNull();
    expect(failedRun.executionMs).toBeNull();
    expect(failedRun.totalMs).toBeNull();
    expect(failedRun.preventedNodeIds).toEqual(['finish']);
  });

  it('returns null latency percentiles when every run fails before mock review completion', async () => {
    const report = await runLocalWorkflowLoadExercise({
      runCount: 2,
      concurrency: 2,
      routeHandler: () => {
        throw new Error('router-failed');
      },
    });

    expect(report.completed).toBe(0);
    expect(report.failed).toBe(2);
    expect(report.outstanding).toBe(0);
    expect(report.mockReviewCohortSize).toBe(0);
    expect(report.executionMs).toEqual({
      count: 0,
      min: null,
      p50: null,
      p95: null,
      p99: null,
      max: null,
    });
    expect(report.totalMs).toEqual({
      count: 0,
      min: null,
      p50: null,
      p95: null,
      p99: null,
      max: null,
    });
  });

  it('isolates simultaneous runs so mutation and failure in one cannot affect another', async () => {
    const gate0 = createDeferred();
    const gate1 = createDeferred();
    let run1Observed: unknown;

    const exercise = runLocalWorkflowLoadExercise({
      runCount: 2,
      concurrency: 2,
      routeHandler: ({ runId }) => ({ items: [{ owner: runId }] }),
      reviewHandler: async ({ runIndex, dependencies }) => {
        if (runIndex === 0) {
          const route = dependencies.route as { items: Array<{ owner: string }> };
          route.items[0]!.owner = 'corrupted';
          await gate0.promise;
          throw new Error('run-0-failed');
        }
        await gate1.promise;
        run1Observed = (dependencies.route as { items: Array<{ owner: string }> }).items[0]!.owner;
        return { owner: run1Observed };
      },
    });

    await flushMicrotasks();
    gate0.resolve(undefined);
    await flushMicrotasks();
    gate1.resolve(undefined);

    const report = await exercise;
    expect(run1Observed).toBe('mock-run-1');
    expect(report.completed).toBe(1);
    expect(report.failed).toBe(1);
    expect(report.runs[0]!.ledger).not.toBe(report.runs[1]!.ledger);
    expect(report.runs[0]!.ledger.records).not.toBe(report.runs[1]!.ledger.records);
    expect(report.runs[0]!.ledger.contentDigest).toBe(fixtureDigest);
    expect(report.runs[1]!.ledger.contentDigest).toBe(fixtureDigest);
    expect(
      replayWorkflowGraph(fixtureDocument, fixtureDigest, report.runs[0]!.ledger).prevented,
    ).toEqual(['finish']);
    expect(
      replayWorkflowGraph(fixtureDocument, fixtureDigest, report.runs[1]!.ledger).completed,
    ).toEqual(['finish', 'route', 'start', 'targeted-review']);
  });

  it('clears pending timers and stops starting queued runs when aborted', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const started: number[] = [];

    const exercise = runLocalWorkflowLoadExercise({
      runCount: 4,
      concurrency: 2,
      signal: controller.signal,
      reviewHandler: async ({ runIndex, signal }) => {
        started.push(runIndex);
        await sleepWithAbort(500, signal);
        return { runIndex };
      },
    });

    await flushMicrotasks();
    expect(started).toEqual([0, 1]);
    expect(vi.getTimerCount()).toBe(2);

    controller.abort();
    const report = await exercise;

    expect(vi.getTimerCount()).toBe(0);
    expect(started).toEqual([0, 1]);
    expect(report.inFlight).toBe(0);
    expect(report.completed).toBe(0);
    expect(report.failed).toBe(0);
    expect(report.outstanding).toBe(4);
  });
});

describe.runIf(process.env.CTR_LOCAL_WORKFLOW_LOAD === '1')(
  'opt-in local workflow load exercise',
  () => {
    it('runs bounded independent DAG ledgers with synthetic handlers and reports timings', async () => {
      const runCount = parseBoundedEnvInt('CTR_LOAD_RUNS', 24, MAX_RUNS);
      const concurrency = parseBoundedEnvInt('CTR_LOAD_CONCURRENCY', 6, MAX_CONCURRENCY);
      const handlerDelayMs = parseBoundedEnvInt(
        'CTR_LOAD_HANDLER_DELAY_MS',
        5,
        MAX_HANDLER_DELAY_MS,
        true,
      );

      const report = await runLocalWorkflowLoadExercise({
        runCount,
        concurrency,
        reviewHandler: async ({ runId, signal }) => {
          await sleepWithAbort(handlerDelayMs, signal);
          return { runId, findings: [], mock: true };
        },
      });

      const summary = {
        syntheticOnly: report.syntheticOnly,
        productionSloCompliance: report.productionSloCompliance,
        workflowKey: report.workflowKey,
        workflowVersion: report.workflowVersion,
        runCount: report.runCount,
        requestedConcurrency: report.requestedConcurrency,
        achievedConcurrency: report.achievedConcurrency,
        handlerDelayMs,
        completed: report.completed,
        failed: report.failed,
        outstanding: report.outstanding,
        inFlight: report.inFlight,
        mockReviewCohortSize: report.mockReviewCohortSize,
        elapsedMs: Number(report.elapsedMs.toFixed(2)),
        waitMs: report.waitMs,
        executionMs: report.executionMs,
        totalMs: report.totalMs,
      };
      console.info(JSON.stringify(summary));

      expect(report.achievedConcurrency).toBeLessThanOrEqual(concurrency);
      expect(report.completed + report.failed).toBe(runCount);
      expect(report.outstanding).toBe(0);
      expect(report.inFlight).toBe(0);
      expect(report.runs.every((run) => run.waitMs !== null && run.waitMs >= 0)).toBe(true);
      expect(
        report.runs.every(
          (run) => run.status !== 'completed' || (run.executionMs !== null && run.executionMs >= 0),
        ),
      ).toBe(true);
    });
  },
);
