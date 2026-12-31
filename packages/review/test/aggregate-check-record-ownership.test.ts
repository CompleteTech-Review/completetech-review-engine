import { describe, expect, it } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  createAggregateCheckLifecycle,
  type CheckRunRecord,
  type CheckRunStatus,
  type CheckRunWriter,
} from '../src/check-run.js';

const runId = '0123456789abcdef0123456789abcdef';
const headSha = 'a'.repeat(40);
const origin = 'https://app.example.test';
const detailsUrl = `${origin}/dashboard/runs/${runId}`;
const fixed = () => new Date('2026-11-17T12:00:00.000Z');

const composed = {
  runId,
  check: {
    name: AGGREGATE_CHECK_NAME,
    head_sha: headSha,
    status: 'completed' as const,
    conclusion: 'failure' as const,
    output: {
      title: AGGREGATE_CHECK_NAME,
      summary: 'Blocking findings',
      text: 'body',
    },
  },
};

function makeRecord(overrides: Partial<CheckRunRecord> = {}): CheckRunRecord {
  return {
    id: 77,
    name: AGGREGATE_CHECK_NAME,
    headSha,
    externalId: `run:${runId}`,
    status: 'queued',
    conclusion: null,
    detailsUrl,
    ...overrides,
  };
}

function withChangingGetter<T>(base: CheckRunRecord, key: keyof CheckRunRecord, values: T[]) {
  let reads = 0;
  const record = { ...base } as Record<string, unknown>;
  Object.defineProperty(record, key, {
    enumerable: true,
    configurable: true,
    get() {
      const value = values[Math.min(reads, values.length - 1)];
      reads += 1;
      return value;
    },
  });
  return {
    record: record as unknown as CheckRunRecord,
    get reads() {
      return reads;
    },
  };
}

describe('aggregate check record ownership', () => {
  it('captures a changing response id getter once during queue, start and complete', async () => {
    const getIds: number[] = [];
    const updateIds: number[] = [];
    let current = makeRecord();

    const createGetter = withChangingGetter(makeRecord({ status: 'queued' }), 'id', [77, 999]);
    const startGetter = withChangingGetter(makeRecord({ status: 'in_progress' }), 'id', [77, 888]);
    const completeGetter = withChangingGetter(
      makeRecord({ status: 'completed', conclusion: 'failure' }),
      'id',
      [77, 555],
    );

    const writer: CheckRunWriter = {
      async create() {
        current = makeRecord({ id: 77, status: 'queued' });
        return createGetter.record;
      },
      async get(id) {
        getIds.push(id);
        return { ...current };
      },
      async update(id, request) {
        updateIds.push(id);
        if (request.status === 'in_progress') {
          current = makeRecord({ id: 77, status: 'in_progress' });
          return startGetter.record;
        }
        current = makeRecord({ id: 77, status: 'completed', conclusion: request.conclusion });
        return completeGetter.record;
      },
    };

    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      now: fixed,
    });

    const queued = await lifecycle.queue();
    expect(createGetter.reads).toBe(1);
    expect(queued.id).toBe(77);
    expect(lifecycle.checkRunId).toBe(77);
    expect(Object.isFrozen(queued)).toBe(true);

    const started = await lifecycle.start();
    expect(startGetter.reads).toBe(1);
    expect(started.id).toBe(77);
    expect(lifecycle.checkRunId).toBe(77);
    expect(Object.isFrozen(started)).toBe(true);

    const completed = await lifecycle.complete(composed);
    expect(completeGetter.reads).toBe(1);
    expect(completed.id).toBe(77);
    expect(completed.conclusion).toBe('failure');
    expect(lifecycle.checkRunId).toBe(77);
    expect(Object.isFrozen(completed)).toBe(true);

    expect(getIds).toEqual([77, 77]);
    expect(updateIds).toEqual([77, 77]);
  });

  it('captures changing getters for non-id response fields once', async () => {
    const statusGetter = withChangingGetter(makeRecord({ status: 'queued' }), 'status', [
      'queued',
      'completed',
    ]);
    const headGetter = withChangingGetter(makeRecord({ status: 'in_progress' }), 'headSha', [
      headSha,
      'b'.repeat(40),
    ]);
    const urlGetter = withChangingGetter(
      makeRecord({ status: 'completed', conclusion: 'failure' }),
      'detailsUrl',
      [detailsUrl, 'https://evil.test/run'],
    );
    let current = makeRecord();

    const writer: CheckRunWriter = {
      async create() {
        current = makeRecord({ status: 'queued' });
        return statusGetter.record;
      },
      async get() {
        return { ...current };
      },
      async update(_id, request) {
        if (request.status === 'in_progress') {
          current = makeRecord({ status: 'in_progress' });
          return headGetter.record;
        }
        current = makeRecord({ status: 'completed', conclusion: request.conclusion });
        return urlGetter.record;
      },
    };

    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      now: fixed,
    });

    const queued = await lifecycle.queue();
    expect(statusGetter.reads).toBe(1);
    expect(queued.status).toBe('queued');

    const started = await lifecycle.start();
    expect(headGetter.reads).toBe(1);
    expect(started.headSha).toBe(headSha);

    const completed = await lifecycle.complete(composed);
    expect(urlGetter.reads).toBe(1);
    expect(completed.detailsUrl).toBe(detailsUrl);
  });

  it('captures headSha and resumed existing id/status getters once during construction', async () => {
    let headShaReads = 0;
    let existingReads = 0;
    let idReads = 0;
    let statusReads = 0;
    const getIds: number[] = [];
    const updateIds: number[] = [];

    const existing = {
      get id() {
        idReads += 1;
        return idReads === 1 ? 42 : 999;
      },
      get status(): CheckRunStatus {
        statusReads += 1;
        return statusReads === 1 ? 'in_progress' : 'completed';
      },
    };

    const options = {
      runId,
      get headSha() {
        headShaReads += 1;
        return headShaReads === 1 ? headSha : 'b'.repeat(40);
      },
      dashboardOrigin: origin,
      get existing() {
        existingReads += 1;
        return existingReads === 1 ? existing : { id: 123, status: 'queued' as const };
      },
      now: fixed,
    };

    const writer: CheckRunWriter = {
      async create() {
        throw new Error('unexpected create');
      },
      async get(id) {
        getIds.push(id);
        return makeRecord({ id, status: 'in_progress' });
      },
      async update(id, request) {
        updateIds.push(id);
        return makeRecord({
          id,
          status: request.status,
          conclusion: request.status === 'completed' ? request.conclusion : null,
        });
      },
    };

    const lifecycle = createAggregateCheckLifecycle(writer, options);
    expect(headShaReads).toBe(1);
    expect(existingReads).toBe(1);
    expect(idReads).toBe(1);
    expect(statusReads).toBe(1);
    expect(lifecycle.checkRunId).toBe(42);
    expect(lifecycle.status).toBe('in_progress');

    const completed = await lifecycle.complete(composed);
    expect(completed.id).toBe(42);
    expect(completed.headSha).toBe(headSha);
    expect(getIds).toEqual([42]);
    expect(updateIds).toEqual([42]);
  });

  it('keeps earlier receipts stable when the writer recycles one mutable response object', async () => {
    const shared = {
      id: 77,
      name: AGGREGATE_CHECK_NAME,
      headSha,
      externalId: `run:${runId}`,
      status: 'queued' as CheckRunStatus,
      conclusion: null as string | null,
      detailsUrl,
    };
    const getIds: number[] = [];
    const updateIds: number[] = [];

    const writer: CheckRunWriter = {
      async create() {
        shared.id = 77;
        shared.status = 'queued';
        shared.conclusion = null;
        return shared;
      },
      async get(id) {
        getIds.push(id);
        return shared;
      },
      async update(id, request) {
        updateIds.push(id);
        // Recycle the same response object and change id after a later step
        shared.id = id;
        shared.status = request.status;
        shared.conclusion = request.status === 'completed' ? request.conclusion : null;
        return shared;
      },
    };

    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      now: fixed,
    });

    const queued = await lifecycle.queue();
    const started = await lifecycle.start();
    const completed = await lifecycle.complete(composed);

    // Mutate the writer's recycled object after completion
    shared.id = 999;
    shared.status = 'queued';
    shared.conclusion = null;
    shared.detailsUrl = 'https://evil.test/mutated';

    expect(queued).toEqual({
      id: 77,
      name: AGGREGATE_CHECK_NAME,
      headSha,
      externalId: `run:${runId}`,
      status: 'queued',
      conclusion: null,
      detailsUrl,
    });
    expect(started).toEqual({
      id: 77,
      name: AGGREGATE_CHECK_NAME,
      headSha,
      externalId: `run:${runId}`,
      status: 'in_progress',
      conclusion: null,
      detailsUrl,
    });
    expect(completed).toEqual({
      id: 77,
      name: AGGREGATE_CHECK_NAME,
      headSha,
      externalId: `run:${runId}`,
      status: 'completed',
      conclusion: 'failure',
      detailsUrl,
    });
    expect(queued).not.toBe(shared);
    expect(started).not.toBe(shared);
    expect(completed).not.toBe(shared);
    expect(getIds).toEqual([77, 77]);
    expect(updateIds).toEqual([77, 77]);
    expect(lifecycle.checkRunId).toBe(77);
  });

  it('permits retry after a malformed preflight read without sending an update', async () => {
    const updateIds: number[] = [];
    const getIds: number[] = [];
    let attempt = 0;

    const writer: CheckRunWriter = {
      async create() {
        throw new Error('unexpected create');
      },
      async get(id) {
        getIds.push(id);
        attempt += 1;
        if (attempt === 1) {
          return 'not-a-record' as unknown as CheckRunRecord;
        }
        if (attempt === 2) {
          return makeRecord({ id: 99, status: 'in_progress' });
        }
        return makeRecord({ id, status: 'in_progress' });
      },
      async update(id, request) {
        updateIds.push(id);
        return makeRecord({
          id,
          status: request.status,
          conclusion: request.status === 'completed' ? request.conclusion : null,
        });
      },
    };

    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      existing: { id: 42, status: 'in_progress' },
      now: fixed,
    });

    await expect(lifecycle.complete(composed)).rejects.toMatchObject({ reason: 'response' });
    expect(lifecycle.status).toBe('in_progress');
    expect(lifecycle.checkRunId).toBe(42);
    expect(updateIds).toEqual([]);

    await expect(lifecycle.complete(composed)).rejects.toMatchObject({ reason: 'response' });
    expect(lifecycle.status).toBe('in_progress');
    expect(lifecycle.checkRunId).toBe(42);
    expect(updateIds).toEqual([]);

    const completed = await lifecycle.complete(composed);
    expect(completed.id).toBe(42);
    expect(completed.status).toBe('completed');
    expect(getIds).toEqual([42, 42, 42]);
    expect(updateIds).toEqual([42]);
  });

  it('requires reconciliation after an invalid create confirmation', async () => {
    let createCalls = 0;
    const writer: CheckRunWriter = {
      async create() {
        createCalls += 1;
        return null as unknown as CheckRunRecord;
      },
      async get() {
        throw new Error('unexpected get');
      },
      async update() {
        throw new Error('unexpected update');
      },
    };

    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      now: fixed,
    });

    await expect(lifecycle.queue()).rejects.toMatchObject({ reason: 'response' });
    expect(lifecycle.status).toBe('create_uncertain');
    expect(lifecycle.checkRunId).toBeUndefined();

    await expect(lifecycle.queue()).rejects.toMatchObject({ reason: 'transition' });
    expect(createCalls).toBe(1);
  });

  it('requires reconciliation after an invalid update confirmation and retains the first id', async () => {
    let updateCalls = 0;
    const writer: CheckRunWriter = {
      async create() {
        throw new Error('unexpected create');
      },
      async get(id) {
        return makeRecord({ id, status: 'in_progress' });
      },
      async update() {
        updateCalls += 1;
        return makeRecord({ id: 99, status: 'completed', conclusion: 'failure' });
      },
    };

    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      existing: { id: 42, status: 'in_progress' },
      now: fixed,
    });

    await expect(lifecycle.complete(composed)).rejects.toMatchObject({ reason: 'response' });
    expect(lifecycle.status).toBe('update_uncertain');
    expect(lifecycle.checkRunId).toBe(42);

    await expect(lifecycle.complete(composed)).rejects.toMatchObject({ reason: 'transition' });
    expect(updateCalls).toBe(1);
  });
});
