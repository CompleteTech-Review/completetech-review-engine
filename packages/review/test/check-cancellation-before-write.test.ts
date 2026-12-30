import { describe, expect, it } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  createAggregateCheckLifecycle,
  type CheckRunRecord,
  type CheckRunWriter,
} from '../src/check-run.js';

const headSha = 'a'.repeat(40);
const runId = '0123456789abcdef0123456789abcdef';
const detailsUrl = `https://app.example.test/dashboard/runs/${runId}`;
const checkId = 42;
const completed = {
  runId,
  check: {
    name: AGGREGATE_CHECK_NAME,
    head_sha: headSha,
    status: 'completed' as const,
    conclusion: 'success' as const,
    output: { title: 'CompleteTech Review', summary: 'ok', text: '' },
  },
};

function record(status: CheckRunRecord['status'] = 'in_progress'): CheckRunRecord {
  return {
    id: checkId,
    name: AGGREGATE_CHECK_NAME,
    headSha,
    externalId: `run:${runId}`,
    status,
    conclusion: null,
    detailsUrl,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

describe('aggregate check cancellation before write', () => {
  it('rejects pre-cancelled queue, start and completion before any writer call', async () => {
    const calls: string[] = [];
    const writer: CheckRunWriter = {
      async create() {
        calls.push('create');
        return record('queued');
      },
      async get() {
        calls.push('get');
        return record();
      },
      async update(_id, request) {
        calls.push(`update:${request.status}`);
        return request.status === 'in_progress'
          ? record(request.status)
          : {
              ...record(request.status),
              conclusion: request.conclusion,
            };
      },
    };
    const queueLifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: 'https://app.example.test',
    });
    const queueAbort = new AbortController();
    queueAbort.abort();
    await expect(queueLifecycle.queue(queueAbort.signal)).rejects.toThrow();

    const updateLifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: 'https://app.example.test',
      existing: { id: checkId, status: 'in_progress' },
    });
    const updateAbort = new AbortController();
    updateAbort.abort();
    await expect(updateLifecycle.start(updateAbort.signal)).rejects.toThrow();
    await expect(updateLifecycle.complete(completed, updateAbort.signal)).rejects.toThrow();

    expect(calls).toEqual([]);
    expect(queueLifecycle.status).toBe('unstarted');
    expect(updateLifecycle.status).toBe('in_progress');
    expect(updateLifecycle.checkRunId).toBe(checkId);
  });

  it('rechecks after get, preserves state and retries with the same identity and URL', async () => {
    const calls: string[] = [];
    const read = deferred<CheckRunRecord>();
    let deferRead = true;
    const writer: CheckRunWriter = {
      async create() {
        calls.push('create');
        return record('queued');
      },
      get(id) {
        calls.push(`get:${id}`);
        if (deferRead) return read.promise;
        return Promise.resolve(record());
      },
      async update(id, request) {
        calls.push(`update:${id}:${request.status}:${request.details_url}`);
        return request.status === 'in_progress'
          ? record(request.status)
          : { ...record(request.status), conclusion: request.conclusion };
      },
    };
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: 'https://app.example.test',
      existing: { id: checkId, status: 'in_progress' },
    });
    const controller = new AbortController();
    const pending = lifecycle.complete(completed, controller.signal);
    await Promise.resolve();
    controller.abort();
    read.resolve(record());
    await expect(pending).rejects.toThrow();
    expect(lifecycle.status).toBe('in_progress');
    expect(lifecycle.checkRunId).toBe(checkId);
    expect(calls).toEqual([`get:${checkId}`]);

    deferRead = false;
    await lifecycle.complete(completed, new AbortController().signal);
    expect(calls).toEqual([
      `get:${checkId}`,
      `get:${checkId}`,
      `update:${checkId}:completed:${detailsUrl}`,
    ]);
    expect(lifecycle.status).toBe('completed');
    expect(lifecycle.checkRunId).toBe(checkId);
  });
});
