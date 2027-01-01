import { describe, expect, it } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  createAggregateCheckLifecycle,
  type CheckRunAnnotation,
  type CheckRunRecord,
  type CheckRunWriter,
} from '../src/check-run.js';

const runId = '0123456789abcdef0123456789abcdef';
const headSha = 'a'.repeat(40);
const detailsUrl = `https://app.example.test/dashboard/runs/${runId}`;
const checkId = 42;

function annotation(index: number): CheckRunAnnotation {
  return {
    path: `src/file-${index}.ts`,
    start_line: index + 1,
    end_line: index + 1,
    annotation_level: 'failure',
    message: `Finding ${index}`,
  };
}

function harness(
  options: {
    afterAppend?: (record: CheckRunRecord) => CheckRunRecord | Promise<CheckRunRecord>;
    append?: () => Promise<void>;
  } = {},
) {
  const calls: string[] = [];
  let current: CheckRunRecord = {
    id: checkId,
    name: AGGREGATE_CHECK_NAME,
    headSha,
    externalId: `run:${runId}`,
    status: 'in_progress',
    conclusion: null,
    detailsUrl,
  };
  const writer: CheckRunWriter = {
    async create() {
      throw new Error('unexpected create');
    },
    async get() {
      calls.push('get');
      if (calls.filter((call) => call === 'get').length === 2 && options?.afterAppend) {
        return options.afterAppend(current);
      }
      return current;
    },
    async appendAnnotations(_id, _output, annotations) {
      for (let offset = 0; offset < annotations.length; offset += 50) {
        calls.push(`append:${Math.min(50, annotations.length - offset)}`);
        await options?.append?.();
      }
    },
    async update(id, request) {
      calls.push('update');
      current = {
        ...current,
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
    dashboardOrigin: 'https://app.example.test',
    existing: { id: checkId, status: 'in_progress' },
    now: () => new Date('2026-11-17T12:00:00.000Z'),
  });
  const complete = (signal?: AbortSignal) =>
    lifecycle.complete(
      {
        runId,
        check: {
          name: AGGREGATE_CHECK_NAME,
          head_sha: headSha,
          status: 'completed',
          conclusion: 'failure',
          output: { title: AGGREGATE_CHECK_NAME, summary: 'summary', text: 'body' },
        },
        annotations: Array.from({ length: 62 }, (_, index) => annotation(index)),
      },
      signal,
    );
  return { calls, complete, lifecycle };
}

describe('aggregate annotation final read', () => {
  it('reads the same in-progress check after all append batches and before completion', async () => {
    const state = harness();

    await state.complete();

    expect(state.calls).toEqual(['get', 'append:50', 'append:12', 'get', 'update']);
    expect(state.lifecycle.status).toBe('completed');
  });

  it.each([
    ['changed head', { headSha: 'b'.repeat(40) }],
    ['changed dashboard URL', { detailsUrl: 'https://app.example.test/other' }],
    ['competing completion', { status: 'completed' as const, conclusion: 'success' }],
  ])('preserves uncertainty and does not complete after %s', async (_label, patch) => {
    const state = harness({ afterAppend: (record) => ({ ...record, ...patch }) });

    await expect(state.complete()).rejects.toMatchObject({ reason: 'response' });
    expect(state.calls).toEqual(['get', 'append:50', 'append:12', 'get']);
    expect(state.lifecycle.status).toBe('update_uncertain');
    await expect(state.complete()).rejects.toMatchObject({ reason: 'transition' });
    expect(state.calls).toEqual(['get', 'append:50', 'append:12', 'get']);
  });

  it('preserves uncertainty when post-append readback is unavailable', async () => {
    const state = harness({
      afterAppend: async () => {
        throw new Error('read unavailable');
      },
    });

    await expect(state.complete()).rejects.toThrow('read unavailable');
    expect(state.calls).toEqual(['get', 'append:50', 'append:12', 'get']);
    expect(state.lifecycle.status).toBe('update_uncertain');
  });

  it('preserves uncertainty when cancellation arrives after append acknowledgment', async () => {
    const controller = new AbortController();
    const state = harness({
      append: async () => {
        controller.abort(new Error('cancelled after append'));
      },
    });

    await expect(state.complete(controller.signal)).rejects.toThrow('cancelled after append');
    expect(state.calls).toEqual(['get', 'append:50', 'append:12']);
    expect(state.lifecycle.status).toBe('update_uncertain');
  });
});
