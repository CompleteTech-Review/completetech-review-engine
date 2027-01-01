import { describe, expect, it } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  CheckRunLifecycleError,
  createAggregateCheckLifecycle,
  type CheckRunAnnotation,
  type CheckRunRecord,
  type CheckRunUpdateRequest,
  type CheckRunWriter,
} from '../src/check-run.js';

const runId = '0123456789abcdef0123456789abcdef';
const headSha = 'a'.repeat(40);
const dashboardOrigin = 'https://app.example.test';
const detailsUrl = `${dashboardOrigin}/dashboard/runs/${runId}`;
const checkId = 42;

const annotations: readonly CheckRunAnnotation[] = [
  {
    path: 'src/index.ts',
    start_line: 1,
    end_line: 1,
    annotation_level: 'failure',
    message: 'Finding 1',
  },
];

function fakeClock(values: readonly string[]) {
  let index = 0;
  return () => {
    const value = values[Math.min(index, values.length - 1)]!;
    index += 1;
    return {
      toISOString: () => value,
    } as Date;
  };
}

function harness(options: {
  times: readonly string[];
  existing?: Readonly<{ id: number; status: 'queued' | 'in_progress' | 'completed' }>;
  beforeStartGet?: (attempt: number) => void;
  failStartUpdate?: () => void;
}) {
  const calls: string[] = [];
  const updates: CheckRunUpdateRequest[] = [];
  let getCount = 0;
  let current: CheckRunRecord | undefined = options.existing
    ? {
        id: options.existing.id,
        name: AGGREGATE_CHECK_NAME,
        headSha,
        externalId: `run:${runId}`,
        status: options.existing.status,
        conclusion: options.existing.status === 'completed' ? 'success' : null,
        detailsUrl,
      }
    : undefined;

  const writer: CheckRunWriter = {
    async create(request) {
      calls.push('create');
      current = {
        id: checkId,
        name: request.name,
        headSha: request.head_sha,
        externalId: request.external_id,
        status: 'queued',
        conclusion: null,
        detailsUrl: request.details_url,
      };
      return current;
    },
    async get() {
      calls.push('get');
      getCount += 1;
      if (current?.status === 'queued') {
        options.beforeStartGet?.(getCount);
      }
      if (!current) throw new Error('missing check');
      return current;
    },
    async appendAnnotations() {
      calls.push('append');
    },
    async update(id, request) {
      calls.push(`update:${request.status}`);
      updates.push(request);
      if (request.status === 'in_progress') {
        options.failStartUpdate?.();
      }
      current = {
        ...current!,
        id,
        status: request.status,
        conclusion: request.status === 'completed' ? request.conclusion : null,
      };
      return current;
    },
  };

  const lifecycle = createAggregateCheckLifecycle(writer, {
    runId,
    headSha,
    dashboardOrigin,
    ...(options.existing ? { existing: options.existing } : {}),
    now: fakeClock(options.times),
  });

  const complete = (withAnnotations = true) =>
    lifecycle.complete({
      runId,
      check: {
        name: AGGREGATE_CHECK_NAME,
        head_sha: headSha,
        status: 'completed',
        conclusion: 'failure',
        output: { title: AGGREGATE_CHECK_NAME, summary: 'summary', text: 'body' },
      },
      ...(withAnnotations ? { annotations } : {}),
    });

  return { calls, updates, lifecycle, complete };
}

describe('aggregate check clock ordering', () => {
  it('rejects a backward completion timestamp before any read, append, or update and recovers on a corrected clock', async () => {
    const state = harness({
      times: ['2026-11-17T12:00:05.000Z', '2026-11-17T12:00:04.999Z', '2026-11-17T12:00:06.000Z'],
    });

    await state.lifecycle.queue();
    await state.lifecycle.start();
    const callsBeforeComplete = state.calls.length;

    await expect(state.complete(true)).rejects.toThrow(CheckRunLifecycleError);
    expect(state.lifecycle.status).toBe('in_progress');
    expect(state.calls.length).toBe(callsBeforeComplete);
    expect(state.calls).not.toContain('append');
    expect(state.updates).toHaveLength(1);

    const record = await state.complete(true);
    expect(record.status).toBe('completed');
    expect(record.detailsUrl).toBe(detailsUrl);
    expect(state.lifecycle.status).toBe('completed');
    expect(state.calls).toEqual([
      'create',
      'get',
      'update:in_progress',
      'get',
      'append',
      'get',
      'update:completed',
    ]);
    expect(state.updates[0]).toMatchObject({
      status: 'in_progress',
      started_at: '2026-11-17T12:00:05.000Z',
      details_url: detailsUrl,
    });
    expect(state.updates[1]).toMatchObject({
      status: 'completed',
      completed_at: '2026-11-17T12:00:06.000Z',
      details_url: detailsUrl,
    });
  });

  it('allows completion at the exact same millisecond as start', async () => {
    const state = harness({
      times: ['2026-11-17T12:00:05.123Z', '2026-11-17T12:00:05.123Z'],
    });

    await state.lifecycle.queue();
    await state.lifecycle.start();
    const record = await state.complete(false);

    expect(record.status).toBe('completed');
    expect(state.updates).toMatchObject([
      { status: 'in_progress', started_at: '2026-11-17T12:00:05.123Z' },
      { status: 'completed', completed_at: '2026-11-17T12:00:05.123Z' },
    ]);
  });

  it('allows completion after crossing UTC midnight', async () => {
    const state = harness({
      times: ['2026-11-17T23:59:59.999Z', '2026-11-18T00:00:00.000Z'],
    });

    await state.lifecycle.queue();
    await state.lifecycle.start();
    const record = await state.complete(false);

    expect(record.status).toBe('completed');
    expect(state.updates).toMatchObject([
      { status: 'in_progress', started_at: '2026-11-17T23:59:59.999Z' },
      { status: 'completed', completed_at: '2026-11-18T00:00:00.000Z' },
    ]);
  });

  it('retains the acknowledged start timestamp when retrying start after a failed preflight', async () => {
    const state = harness({
      times: ['2026-11-17T12:00:20.000Z', '2026-11-17T12:00:10.000Z', '2026-11-17T12:00:10.000Z'],
      beforeStartGet(attempt) {
        if (attempt === 1) {
          throw new Error('transient read failure');
        }
      },
    });

    await state.lifecycle.queue();
    await expect(state.lifecycle.start()).rejects.toThrow('transient read failure');
    expect(state.lifecycle.status).toBe('queued');
    expect(state.updates).toHaveLength(0);

    await state.lifecycle.start();
    expect(state.lifecycle.status).toBe('in_progress');

    const record = await state.complete(false);
    expect(record.status).toBe('completed');
    expect(state.updates).toMatchObject([
      { status: 'in_progress', started_at: '2026-11-17T12:00:10.000Z' },
      { status: 'completed', completed_at: '2026-11-17T12:00:10.000Z' },
    ]);
  });

  it('rejects completion earlier than the retried start timestamp', async () => {
    const state = harness({
      times: ['2026-11-17T12:00:05.000Z', '2026-11-17T12:00:10.000Z', '2026-11-17T12:00:09.999Z'],
      beforeStartGet(attempt) {
        if (attempt === 1) {
          throw new Error('transient read failure');
        }
      },
    });

    await state.lifecycle.queue();
    await expect(state.lifecycle.start()).rejects.toThrow('transient read failure');
    await state.lifecycle.start();

    await expect(state.complete(true)).rejects.toMatchObject({ reason: 'configuration' });
    expect(state.lifecycle.status).toBe('in_progress');
    expect(state.calls).not.toContain('append');
    expect(state.updates).toHaveLength(1);
  });

  it.each([
    ['non-existent February 30', '2026-02-30T12:00:00.000Z'],
    ['non-leap-year February 29', '2026-02-29T00:00:00.000Z'],
    ['month 13', '2026-13-01T00:00:00.000Z'],
    ['hour 24', '2026-11-17T24:00:00.000Z'],
    ['minute 60', '2026-11-17T12:60:00.000Z'],
    ['second 60', '2026-11-17T12:00:60.000Z'],
  ])('rejects invalid UTC instant (%s) on start and completion', async (_label, invalid) => {
    const startState = harness({ times: [invalid] });
    await startState.lifecycle.queue();
    await expect(startState.lifecycle.start()).rejects.toMatchObject({ reason: 'configuration' });
    expect(startState.lifecycle.status).toBe('queued');
    expect(startState.updates).toHaveLength(0);

    const completeState = harness({ times: ['2026-11-17T12:00:00.000Z', invalid] });
    await completeState.lifecycle.queue();
    await completeState.lifecycle.start();
    await expect(completeState.complete(true)).rejects.toMatchObject({ reason: 'configuration' });
    expect(completeState.lifecycle.status).toBe('in_progress');
    expect(completeState.calls).not.toContain('append');
    expect(completeState.updates).toHaveLength(1);
  });

  it('allows valid UTC instant on leap day', async () => {
    const state = harness({
      times: ['2024-02-29T23:59:59.500Z', '2024-03-01T00:00:00.500Z'],
    });

    await state.lifecycle.queue();
    await state.lifecycle.start();
    const record = await state.complete(false);

    expect(record.status).toBe('completed');
  });

  it('completes a resumed in_progress check when no start time is available', async () => {
    const state = harness({
      existing: { id: checkId, status: 'in_progress' },
      times: ['2026-11-17T12:00:00.000Z'],
    });

    const record = await state.complete(false);
    expect(record.status).toBe('completed');
    expect(record.detailsUrl).toBe(detailsUrl);
    expect(state.updates).toMatchObject([
      { status: 'completed', completed_at: '2026-11-17T12:00:00.000Z' },
    ]);
  });

  it('still rejects an invalid completion date on a resumed in_progress check', async () => {
    const state = harness({
      existing: { id: checkId, status: 'in_progress' },
      times: ['2026-02-30T00:00:00.000Z'],
    });

    await expect(state.complete(true)).rejects.toMatchObject({ reason: 'configuration' });
    expect(state.lifecycle.status).toBe('in_progress');
    expect(state.calls).toEqual([]);
  });

  it('preserves update_uncertain when start update fails', async () => {
    const state = harness({
      times: ['2026-11-17T12:00:00.000Z', '2026-11-17T12:00:01.000Z'],
      failStartUpdate() {
        throw new Error('network error');
      },
    });

    await state.lifecycle.queue();
    await expect(state.lifecycle.start()).rejects.toThrow('network error');
    expect(state.lifecycle.status).toBe('update_uncertain');
    await expect(state.complete(false)).rejects.toMatchObject({ reason: 'transition' });
  });
});
