import { describe, expect, it } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  CheckRunLifecycleError,
  createAggregateCheckLifecycle,
  type CheckRunAnnotation,
  type CheckRunCreateRequest,
  type CheckRunOutput,
  type CheckRunRecord,
  type CheckRunUpdateRequest,
  type CheckRunWriter,
} from '../src/check-run.js';

const headSha = 'a'.repeat(40);
const origin = 'https://app.example.test';
const runId = '0123456789abcdef0123456789abcdef';
const detailsUrl = `${origin}/dashboard/runs/${runId}`;
const fixed = () => new Date('2026-11-17T12:00:00.000Z');
const checkId = 42;

const composed = {
  runId,
  check: {
    name: AGGREGATE_CHECK_NAME,
    head_sha: headSha,
    status: 'completed' as const,
    conclusion: 'failure' as const,
    output: { title: AGGREGATE_CHECK_NAME, summary: 'Blocking findings', text: 'body' },
  },
};

function makeAnnotations(count: number): CheckRunAnnotation[] {
  return Array.from({ length: count }, (_, index) => ({
    path: `src/file-${index}.ts`,
    start_line: index + 1,
    end_line: index + 1,
    annotation_level: index % 3 === 0 ? 'failure' : index % 3 === 1 ? 'warning' : 'notice',
    message: `Finding ${index + 1}`,
  }));
}

type RecordedCall =
  | { kind: 'get'; id: number }
  | { kind: 'create'; request: CheckRunCreateRequest }
  | {
      kind: 'appendAnnotations';
      id: number;
      output: CheckRunOutput;
      annotations: readonly CheckRunAnnotation[];
    }
  | { kind: 'update'; id: number; request: CheckRunUpdateRequest };

function createRecordingWriter(options?: {
  includeAppend?: boolean;
  onGet?: (
    record: CheckRunRecord,
    signal?: AbortSignal,
  ) => CheckRunRecord | Promise<CheckRunRecord>;
  onAppend?: (
    id: number,
    output: CheckRunOutput,
    annotations: readonly CheckRunAnnotation[],
    signal?: AbortSignal,
  ) => Promise<void>;
  onUpdate?: (
    id: number,
    request: CheckRunUpdateRequest,
    record: CheckRunRecord,
    signal?: AbortSignal,
  ) => CheckRunRecord | Promise<CheckRunRecord>;
}) {
  const calls: RecordedCall[] = [];
  let current: CheckRunRecord = {
    id: checkId,
    name: AGGREGATE_CHECK_NAME,
    headSha,
    externalId: `run:${runId}`,
    status: 'in_progress',
    conclusion: null,
    detailsUrl,
  };

  const base: CheckRunWriter = {
    create(request) {
      calls.push({ kind: 'create', request });
      current = {
        id: checkId,
        name: request.name,
        headSha: request.head_sha,
        externalId: request.external_id,
        status: 'queued',
        conclusion: null,
        detailsUrl: request.details_url,
      };
      return Promise.resolve(current);
    },
    async get(id, signal) {
      calls.push({ kind: 'get', id });
      return options?.onGet ? options.onGet(current, signal) : current;
    },
    async update(id, request, signal) {
      calls.push({ kind: 'update', id, request });
      const next: CheckRunRecord = {
        id,
        name: AGGREGATE_CHECK_NAME,
        headSha,
        externalId: `run:${runId}`,
        status: request.status,
        conclusion: request.status === 'completed' ? request.conclusion : null,
        detailsUrl: request.details_url,
      };
      if (options?.onUpdate) {
        return options.onUpdate(id, request, next, signal);
      }
      current = next;
      return current;
    },
  };

  const writer: CheckRunWriter =
    options?.includeAppend === false
      ? base
      : {
          ...base,
          async appendAnnotations(id, output, annotations, signal) {
            calls.push({
              kind: 'appendAnnotations',
              id,
              output: { ...output },
              annotations: annotations.map((item) => ({ ...item })),
            });
            if (options?.onAppend) {
              await options.onAppend(id, output, annotations, signal);
            }
          },
        };

  return { writer, calls };
}

describe('aggregate annotation delivery', () => {
  it('verifies identity, reuses bounded output, delegates batching before terminal update', async () => {
    const { writer, calls } = createRecordingWriter();
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      existing: { id: checkId, status: 'in_progress' },
      now: fixed,
    });
    const oversizedSummary = '🌱'.repeat(65_536);
    const oversizedText = 'x'.repeat(65_536);
    const annotations = makeAnnotations(62);

    const record = await lifecycle.complete({
      ...composed,
      check: {
        ...composed.check,
        output: { title: AGGREGATE_CHECK_NAME, summary: oversizedSummary, text: oversizedText },
      },
      annotations,
    });

    expect(record.status).toBe('completed');
    expect(record.conclusion).toBe('failure');
    expect(lifecycle.status).toBe('completed');
    expect(calls.map((call) => call.kind)).toEqual(['get', 'appendAnnotations', 'get', 'update']);

    const appendCall = calls[1];
    const updateCall = calls[3];
    if (appendCall?.kind !== 'appendAnnotations' || updateCall?.kind !== 'update') {
      throw new Error('expected appendAnnotations followed by update');
    }
    expect(appendCall.id).toBe(checkId);
    expect(appendCall.annotations).toEqual(annotations);
    expect(updateCall.id).toBe(checkId);
    expect(updateCall.request.status).toBe('completed');
    if (updateCall.request.status !== 'completed') throw new Error('expected completed update');
    expect(appendCall.output).toEqual(updateCall.request.output);
    expect(Array.from(appendCall.output.summary)).toHaveLength(65_535);
    expect(Array.from(appendCall.output.text)).toHaveLength(65_535);
  });

  it('snapshots annotations so caller mutation during preflight read cannot alter delivery', async () => {
    const annotations = makeAnnotations(2);
    const { writer, calls } = createRecordingWriter({
      onGet(record) {
        annotations[0] = { ...annotations[0]!, message: 'mutated' };
        annotations.pop();
        return record;
      },
    });
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      existing: { id: checkId, status: 'in_progress' },
      now: fixed,
    });

    await lifecycle.complete({ ...composed, annotations });

    const appendCall = calls.find((call) => call.kind === 'appendAnnotations');
    expect(appendCall).toMatchObject({
      kind: 'appendAnnotations',
      id: checkId,
      annotations: makeAnnotations(2),
    });
  });

  it('skips appendAnnotations when annotations are omitted or empty', async () => {
    for (const annotations of [undefined, [] as const]) {
      const { writer, calls } = createRecordingWriter({ includeAppend: false });
      const lifecycle = createAggregateCheckLifecycle(writer, {
        runId,
        headSha,
        dashboardOrigin: origin,
        existing: { id: checkId, status: 'in_progress' },
        now: fixed,
      });

      const payload = annotations === undefined ? composed : { ...composed, annotations };
      const record = await lifecycle.complete(payload);
      expect(record.status).toBe('completed');
      expect(calls.map((call) => call.kind)).toEqual(['get', 'update']);
    }
  });

  it('refuses non-empty annotations when the writer lacks appendAnnotations before any I/O', async () => {
    const { writer, calls } = createRecordingWriter({ includeAppend: false });
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      existing: { id: checkId, status: 'in_progress' },
      now: fixed,
    });

    await expect(
      lifecycle.complete({ ...composed, annotations: makeAnnotations(1) }),
    ).rejects.toMatchObject({ reason: 'configuration' });
    expect(calls).toEqual([]);
    expect(lifecycle.status).toBe('in_progress');
  });

  it('rejects malformed annotations input before any I/O', async () => {
    const { writer, calls } = createRecordingWriter();
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      existing: { id: checkId, status: 'in_progress' },
      now: fixed,
    });

    await expect(
      lifecycle.complete({
        ...composed,
        annotations: 'not-an-array' as unknown as readonly CheckRunAnnotation[],
      }),
    ).rejects.toBeInstanceOf(CheckRunLifecycleError);
    await expect(
      lifecycle.complete({
        ...composed,
        annotations: [null as unknown as CheckRunAnnotation],
      }),
    ).rejects.toMatchObject({ reason: 'configuration' });
    expect(calls).toEqual([]);
    expect(lifecycle.status).toBe('in_progress');
  });

  it.each([
    ['another id', { id: 99 }],
    ['another name', { name: 'Other Check' }],
    ['another head SHA', { headSha: 'b'.repeat(40) }],
    ['another external ID', { externalId: 'run:other' }],
    ['another details URL', { detailsUrl: 'https://evil.example.test/runs/1' }],
    ['a queued check', { status: 'queued' as const }],
    ['a completed check', { status: 'completed' as const, conclusion: 'success' }],
    ['an existing conclusion', { conclusion: 'failure' }],
  ])('does not append or update when preflight read drifts to %s', async (_label, patch) => {
    const { writer, calls } = createRecordingWriter({
      onGet: (record) => ({ ...record, ...patch }),
    });
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      existing: { id: checkId, status: 'in_progress' },
      now: fixed,
    });

    await expect(
      lifecycle.complete({ ...composed, annotations: makeAnnotations(2) }),
    ).rejects.toMatchObject({ reason: 'response' });
    expect(calls.map((call) => call.kind)).toEqual(['get']);
    expect(lifecycle.status).toBe('in_progress');
  });

  it('prevents repeated appends on concurrent completion calls', async () => {
    let releaseAppend!: () => void;
    const appendStarted = new Promise<void>((resolve) => {
      // resolved inside onAppend
      releaseAppend = resolve;
    });
    let continueAppend!: () => void;
    const { writer, calls } = createRecordingWriter({
      onAppend: async () => {
        releaseAppend();
        await new Promise<void>((resolve) => {
          continueAppend = resolve;
        });
      },
    });
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      existing: { id: checkId, status: 'in_progress' },
      now: fixed,
    });

    const first = lifecycle.complete({ ...composed, annotations: makeAnnotations(2) });
    await appendStarted;
    await expect(
      lifecycle.complete({ ...composed, annotations: makeAnnotations(2) }),
    ).rejects.toMatchObject({ reason: 'transition' });
    continueAppend();
    await expect(first).resolves.toMatchObject({ status: 'completed' });
    expect(calls.map((call) => call.kind)).toEqual(['get', 'appendAnnotations', 'get', 'update']);
  });

  it('does not send annotations or update when cancelled before append begins', async () => {
    const controller = new AbortController();
    const { writer, calls } = createRecordingWriter({
      onGet(record) {
        controller.abort(new Error('cancelled before append'));
        return record;
      },
    });
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      existing: { id: checkId, status: 'in_progress' },
      now: fixed,
    });

    await expect(
      lifecycle.complete({ ...composed, annotations: makeAnnotations(3) }, controller.signal),
    ).rejects.toThrow('cancelled before append');
    expect(calls.map((call) => call.kind)).toEqual(['get']);
    expect(lifecycle.status).toBe('in_progress');
  });

  it('requires reconciliation when cancelled during append and never replays', async () => {
    const controller = new AbortController();
    const { writer, calls } = createRecordingWriter({
      onAppend: async () => {
        controller.abort(new Error('cancelled mid-append'));
        controller.signal.throwIfAborted();
      },
    });
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      existing: { id: checkId, status: 'in_progress' },
      now: fixed,
    });

    await expect(
      lifecycle.complete({ ...composed, annotations: makeAnnotations(55) }, controller.signal),
    ).rejects.toThrow('cancelled mid-append');
    expect(lifecycle.status).toBe('update_uncertain');
    await expect(
      lifecycle.complete({ ...composed, annotations: makeAnnotations(55) }),
    ).rejects.toMatchObject({ reason: 'transition' });
    expect(calls.map((call) => call.kind)).toEqual(['get', 'appendAnnotations']);
  });

  it('requires reconciliation after a partially accepted or ambiguous append without replay or completion', async () => {
    const accepted: CheckRunAnnotation[] = [];
    const { writer, calls } = createRecordingWriter({
      onAppend: async (_id, _output, annotations) => {
        accepted.push(...annotations.slice(0, 50));
        throw new Error('batch 2 transport timeout');
      },
    });
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      existing: { id: checkId, status: 'in_progress' },
      now: fixed,
    });

    await expect(
      lifecycle.complete({ ...composed, annotations: makeAnnotations(75) }),
    ).rejects.toThrow('batch 2 transport timeout');
    expect(accepted).toHaveLength(50);
    expect(lifecycle.status).toBe('update_uncertain');
    await expect(
      lifecycle.complete({ ...composed, annotations: makeAnnotations(75) }),
    ).rejects.toThrow('check run update requires reconciliation');
    expect(calls.map((call) => call.kind)).toEqual(['get', 'appendAnnotations']);
  });

  it('requires reconciliation if terminal update fails after append without repeating append', async () => {
    const { writer, calls } = createRecordingWriter({
      onUpdate: async () => {
        throw new Error('completion update failed');
      },
    });
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      existing: { id: checkId, status: 'in_progress' },
      now: fixed,
    });

    await expect(
      lifecycle.complete({ ...composed, annotations: makeAnnotations(5) }),
    ).rejects.toThrow('completion update failed');
    expect(lifecycle.status).toBe('update_uncertain');
    await expect(
      lifecycle.complete({ ...composed, annotations: makeAnnotations(5) }),
    ).rejects.toMatchObject({ reason: 'transition' });
    expect(calls.map((call) => call.kind)).toEqual(['get', 'appendAnnotations', 'get', 'update']);
  });

  it('keeps transition errors ahead of missing append capability checks', async () => {
    const { writer, calls } = createRecordingWriter({ includeAppend: false });
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      existing: { id: checkId, status: 'completed' },
      now: fixed,
    });

    await expect(
      lifecycle.complete({ ...composed, annotations: makeAnnotations(1) }),
    ).rejects.toMatchObject({ reason: 'transition' });
    expect(calls).toEqual([]);
  });
});
