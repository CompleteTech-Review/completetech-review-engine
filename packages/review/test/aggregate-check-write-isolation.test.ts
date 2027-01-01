import { describe, expect, it } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  createAggregateCheckLifecycle,
  type CheckRunRecord,
  type CheckRunUpdateRequest,
  type CheckRunWriter,
} from '../src/check-run.js';

const runId = '0123456789abcdef0123456789abcdef';
const headSha = 'a'.repeat(40);
const detailsUrl = `https://app.example.test/dashboard/runs/${runId}`;
const checkId = 42;

function harness(appendAnnotations: CheckRunWriter['appendAnnotations']) {
  const calls: string[] = [];
  let updateRequest: CheckRunUpdateRequest | undefined;
  const current: CheckRunRecord = {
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
      return current;
    },
    async appendAnnotations(id, output, annotations, signal) {
      calls.push('append');
      return appendAnnotations!(id, output, annotations, signal);
    },
    async update(_id, request) {
      calls.push('update');
      updateRequest = request;
      return {
        ...current,
        status: request.status,
        conclusion: request.status === 'completed' ? request.conclusion : null,
      };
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
          output: {
            title: 'Validated title',
            summary: 's'.repeat(65_536),
            text: 'validated body',
          },
        },
        annotations: [
          {
            path: 'src/file.ts',
            start_line: 1,
            end_line: 1,
            annotation_level: 'failure',
            message: 'Finding',
          },
        ],
      },
      signal,
    );
  return {
    calls,
    complete,
    get updateRequest() {
      return updateRequest;
    },
    lifecycle,
  };
}

describe('aggregate check append write isolation', () => {
  it('keeps the validated bounded completion intact when the append writer mutates its output', async () => {
    let appendOutput: unknown;
    const state = harness(async (_id, output) => {
      appendOutput = output;
      const mutable = output as { title: string; summary: string; text: string };
      mutable.title = 'tampered title';
      mutable.summary = 'x'.repeat(65_536);
      mutable.text = 'tampered body';
    });

    await state.complete();

    expect(appendOutput).not.toBe(
      state.updateRequest?.status === 'completed' ? state.updateRequest.output : undefined,
    );
    expect(state.updateRequest).toMatchObject({
      status: 'completed',
      conclusion: 'failure',
      details_url: detailsUrl,
      output: {
        title: 'Validated title',
        summary: `${'s'.repeat(65_521)}\n… [truncated]`,
        text: 'validated body',
      },
    });
    expect(state.calls).toEqual(['get', 'append', 'get', 'update']);
    expect(state.lifecycle.status).toBe('completed');
  });

  it('keeps a rejected append uncertain without final update or retry', async () => {
    const state = harness(async () => {
      throw new Error('append rejected');
    });

    await expect(state.complete()).rejects.toThrow('append rejected');
    expect(state.lifecycle.status).toBe('update_uncertain');
    await expect(state.complete()).rejects.toMatchObject({ reason: 'transition' });
    expect(state.calls).toEqual(['get', 'append']);
  });

  it('keeps an acknowledged append uncertain when cancellation arrives before final update', async () => {
    const controller = new AbortController();
    const state = harness(async () => {
      controller.abort(new Error('cancelled after append acknowledgment'));
    });

    await expect(state.complete(controller.signal)).rejects.toThrow(
      'cancelled after append acknowledgment',
    );
    expect(state.lifecycle.status).toBe('update_uncertain');
    await expect(state.complete()).rejects.toMatchObject({ reason: 'transition' });
    expect(state.calls).toEqual(['get', 'append']);
  });
});
