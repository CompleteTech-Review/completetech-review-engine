import { describe, expect, it } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  CheckRunLifecycleError,
  assertCheckRunTransition,
  createAggregateCheckLifecycle,
  dashboardRunUrl,
  type CheckRunCreateRequest,
  type CheckRunRecord,
  type CheckRunUpdateRequest,
  type CheckRunWriter,
} from '../src/check-run.js';
import { renderDryRunPayload, type DryRunPayload } from '../src/publisher.js';
import { runMockReview } from '../src/pipeline.js';

const headSha = 'a'.repeat(40);
const origin = 'https://app.example.test';
const runId = '0123456789abcdef0123456789abcdef';
const detailsUrl = `${origin}/dashboard/runs/${runId}`;
const fixed = () => new Date('2026-11-17T12:00:00.000Z');

type Call =
  | { kind: 'create'; request: CheckRunCreateRequest }
  | { kind: 'update'; id: number; request: CheckRunUpdateRequest };

function fakeWriter(tamper?: (record: CheckRunRecord) => CheckRunRecord, persistedRunId = runId) {
  const externalId = `run:${persistedRunId}`;
  const reads: number[] = [];
  let current: CheckRunRecord | undefined;
  const calls: Call[] = [];
  const echo = (record: CheckRunRecord) => (tamper ? tamper(record) : record);
  const writer: CheckRunWriter = {
    create(request) {
      calls.push({ kind: 'create', request });
      current = {
        id: 77,
        name: request.name,
        headSha: request.head_sha,
        externalId: request.external_id,
        status: 'queued',
        conclusion: null,
        detailsUrl: request.details_url,
      };
      return Promise.resolve(echo(current));
    },
    get(id) {
      reads.push(id);
      return Promise.resolve(
        current ?? {
          id,
          name: AGGREGATE_CHECK_NAME,
          headSha,
          externalId,
          status: 'in_progress',
          conclusion: null,
          detailsUrl: `${origin}/dashboard/runs/${persistedRunId}`,
        },
      );
    },
    update(id, request) {
      calls.push({ kind: 'update', id, request });
      current = {
        id,
        name: AGGREGATE_CHECK_NAME,
        headSha,
        externalId,
        status: request.status,
        conclusion: request.status === 'completed' ? request.conclusion : null,
        detailsUrl: request.details_url,
      };
      return Promise.resolve(echo(current));
    },
  };
  return { writer, calls, reads };
}

const composed: Pick<DryRunPayload, 'runId' | 'check'> = {
  runId,
  check: {
    name: AGGREGATE_CHECK_NAME,
    head_sha: headSha,
    status: 'completed',
    conclusion: 'failure',
    output: { title: AGGREGATE_CHECK_NAME, summary: 'Blocking findings', text: 'body' },
  },
};

describe('aggregate check-run lifecycle', () => {
  it('sends queued, then in_progress, then completed with a conclusion and dashboard URL', async () => {
    const { writer, calls } = fakeWriter();
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      now: fixed,
    });
    expect(lifecycle.status).toBe('unstarted');
    await lifecycle.queue();
    expect(lifecycle.status).toBe('queued');
    await lifecycle.start();
    expect(lifecycle.status).toBe('in_progress');
    const done = await lifecycle.complete(composed);
    expect(done).toMatchObject({ id: 77, status: 'completed', conclusion: 'failure' });
    expect(lifecycle.checkRunId).toBe(77);
    expect(calls).toEqual([
      {
        kind: 'create',
        request: {
          name: 'CompleteTech Review',
          head_sha: headSha,
          status: 'queued',
          external_id: `run:${runId}`,
          details_url: detailsUrl,
        },
      },
      {
        kind: 'update',
        id: 77,
        request: {
          status: 'in_progress',
          started_at: '2026-11-17T12:00:00.000Z',
          details_url: detailsUrl,
        },
      },
      {
        kind: 'update',
        id: 77,
        request: {
          status: 'completed',
          conclusion: 'failure',
          completed_at: '2026-11-17T12:00:00.000Z',
          details_url: detailsUrl,
          output: composed.check.output,
        },
      },
    ]);
  });

  it('bounds oversized Unicode output before passing it to the writer', async () => {
    const { writer, calls } = fakeWriter();
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      existing: { id: 9, status: 'in_progress' },
      now: fixed,
    });
    const summary = '🌱'.repeat(65_536);
    const text = 'b'.repeat(65_536);
    await lifecycle.complete({
      ...composed,
      check: { ...composed.check, output: { title: 'Unchanged title', summary, text } },
    });
    const request = calls[0]?.request;
    expect(request?.status).toBe('completed');
    if (request?.status !== 'completed') throw new Error('expected completed update');
    expect(request.output.title).toBe('Unchanged title');
    expect(request.output.summary).toBe('🌱'.repeat(65_521) + '\n… [truncated]');
    expect(Array.from(request.output.summary)).toHaveLength(65_535);
    expect(request.output.text).toBe('b'.repeat(65_521) + '\n… [truncated]');
    expect(Array.from(request.output.text)).toHaveLength(65_535);
    expect(lifecycle.status).toBe('completed');
  });

  it('refuses to skip or repeat a step', async () => {
    const { writer, calls } = fakeWriter();
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
    });
    await expect(lifecycle.start()).rejects.toMatchObject({ reason: 'transition' });
    await expect(lifecycle.complete(composed)).rejects.toMatchObject({ reason: 'transition' });
    await lifecycle.queue();
    await expect(lifecycle.queue()).rejects.toMatchObject({ reason: 'transition' });
    await expect(lifecycle.complete(composed)).rejects.toMatchObject({ reason: 'transition' });
    await lifecycle.start();
    await lifecycle.complete(composed);
    await expect(lifecycle.complete(composed)).rejects.toMatchObject({ reason: 'transition' });
    expect(calls.map((call) => call.request.status)).toEqual([
      'queued',
      'in_progress',
      'completed',
    ]);
  });

  it('resumes an existing check from its persisted status', async () => {
    const { writer, calls, reads } = fakeWriter();
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      existing: { id: 9, status: 'in_progress' },
    });
    await lifecycle.complete(composed);
    expect(reads).toEqual([9]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ kind: 'update', id: 9 });
  });

  it('requires reconciliation when GitHub may have accepted create before a transport error', async () => {
    const { writer, calls } = fakeWriter();
    const acceptThenFail: CheckRunWriter = {
      ...writer,
      async create(request, signal) {
        await writer.create(request, signal);
        throw new Error('network');
      },
    };
    const lifecycle = createAggregateCheckLifecycle(acceptThenFail, {
      runId,
      headSha,
      dashboardOrigin: origin,
    });
    await expect(lifecycle.queue()).rejects.toThrow('network');
    expect(lifecycle.status).toBe('create_uncertain');
    expect(lifecycle.checkRunId).toBeUndefined();
    await expect(lifecycle.queue()).rejects.toThrow('check run creation requires reconciliation');
    expect(calls.map((call) => call.kind)).toEqual(['create']);
  });

  it.each([
    ['another id', { id: 10 }],
    ['another name', { name: 'Other' }],
    ['another head', { headSha: 'b'.repeat(40) }],
    ['another run marker', { externalId: 'run:different' }],
    ['another details URL', { detailsUrl: 'https://elsewhere.test/run' }],
    ['an advanced status', { status: 'completed' as const, conclusion: 'failure' }],
  ])('does not PATCH a resumed ID with %s', async (_label, patch) => {
    const { writer, calls } = fakeWriter();
    const lifecycle = createAggregateCheckLifecycle(
      {
        ...writer,
        async get(id, signal) {
          return { ...(await writer.get(id, signal)), ...patch };
        },
      },
      { runId, headSha, dashboardOrigin: origin, existing: { id: 9, status: 'in_progress' } },
    );
    await expect(lifecycle.complete(composed)).rejects.toMatchObject({ reason: 'response' });
    expect(calls).toEqual([]);
  });

  it.each([
    ['another head', (r: CheckRunRecord) => ({ ...r, headSha: 'b'.repeat(40) })],
    ['another name', (r: CheckRunRecord) => ({ ...r, name: 'Other' })],
    ['another status', (r: CheckRunRecord) => ({ ...r, status: 'completed' as const })],
    ['another details URL', (r: CheckRunRecord) => ({ ...r, detailsUrl: 'https://evil.test/' })],
    ['a conclusion before completion', (r: CheckRunRecord) => ({ ...r, conclusion: 'success' })],
  ])('rejects a response for %s without advancing', async (_label, tamper) => {
    const { writer } = fakeWriter(tamper);
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
    });
    await expect(lifecycle.queue()).rejects.toMatchObject({ reason: 'response' });
    expect(lifecycle.status).toBe('create_uncertain');
    await expect(lifecycle.queue()).rejects.toMatchObject({ reason: 'transition' });
  });

  it('rejects an update response for another check id', async () => {
    const { writer } = fakeWriter((record) =>
      record.status === 'in_progress' ? { ...record, id: 78 } : record,
    );
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
    });
    await lifecycle.queue();
    await expect(lifecycle.start()).rejects.toMatchObject({ reason: 'response' });
    expect(lifecycle.status).toBe('update_uncertain');
    expect(lifecycle.checkRunId).toBe(77);
  });

  it.each([
    ['a different conclusion', (r: CheckRunRecord) => ({ ...r, conclusion: 'success' })],
    ['a missing conclusion', (r: CheckRunRecord) => ({ ...r, conclusion: null })],
  ])('rejects a completed response with %s without advancing', async (_label, tamper) => {
    const { writer, calls } = fakeWriter((record) =>
      record.status === 'completed' ? tamper(record) : record,
    );
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      existing: { id: 9, status: 'in_progress' },
    });
    await expect(lifecycle.complete(composed)).rejects.toMatchObject({ reason: 'response' });
    expect(lifecycle.status).toBe('update_uncertain');
    await expect(lifecycle.complete(composed)).rejects.toMatchObject({ reason: 'transition' });
    expect(calls).toHaveLength(1);
  });

  it('rejects a composed check for another head or name', async () => {
    const { writer } = fakeWriter();
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      existing: { id: 9, status: 'in_progress' },
    });
    await expect(
      lifecycle.complete({ ...composed, check: { ...composed.check, head_sha: 'c'.repeat(40) } }),
    ).rejects.toMatchObject({ reason: 'configuration' });
    await expect(
      lifecycle.complete({
        ...composed,
        check: { ...composed.check, name: 'Other' as typeof AGGREGATE_CHECK_NAME },
      }),
    ).rejects.toMatchObject({
      reason: 'configuration',
    });
    expect(lifecycle.status).toBe('in_progress');
  });

  it('rejects completion from a different run on the same head before reading or writing', async () => {
    const { writer, calls, reads } = fakeWriter();
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      existing: { id: 9, status: 'in_progress' },
    });
    await expect(lifecycle.complete({ ...composed, runId: 'another-run' })).rejects.toMatchObject({
      reason: 'configuration',
    });
    expect(lifecycle.status).toBe('in_progress');
    expect(reads).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('allows retry after a failed preflight read that sent no update', async () => {
    const { writer, calls } = fakeWriter();
    let failRead = true;
    const lifecycle = createAggregateCheckLifecycle(
      {
        ...writer,
        get: async (id, signal) => {
          if (failRead) throw new Error('read failed');
          return writer.get(id, signal);
        },
      },
      { runId, headSha, dashboardOrigin: origin, existing: { id: 9, status: 'in_progress' } },
    );
    await expect(lifecycle.complete(composed)).rejects.toThrow('read failed');
    expect(lifecycle.status).toBe('in_progress');
    expect(calls).toEqual([]);
    failRead = false;
    await expect(lifecycle.complete(composed)).resolves.toMatchObject({ status: 'completed' });
    expect(calls).toHaveLength(1);
  });

  it('blocks another update while an uncertain write could still be applied', async () => {
    const { writer, calls, reads } = fakeWriter();
    const pending: (() => Promise<CheckRunRecord>)[] = [];
    const lifecycle = createAggregateCheckLifecycle(
      {
        ...writer,
        async update(id, request, signal) {
          pending.push(() => writer.update(id, request, signal));
          throw new Error('network');
        },
      },
      { runId, headSha, dashboardOrigin: origin, existing: { id: 9, status: 'in_progress' } },
    );
    await expect(lifecycle.complete(composed)).rejects.toThrow('network');
    expect(lifecycle.status).toBe('update_uncertain');
    expect(lifecycle.checkRunId).toBe(9);
    expect(calls).toEqual([]);
    await expect(lifecycle.complete(composed)).rejects.toThrow(
      'check run update requires reconciliation',
    );
    expect(reads).toEqual([9]);
    expect(pending).toHaveLength(1);
    await expect(pending[0]!()).resolves.toMatchObject({ status: 'completed' });
  });

  it('keeps a reconciled completed check terminal after a restart', async () => {
    const { writer, calls, reads } = fakeWriter();
    const checkRunId = 9;
    const lifecycle = createAggregateCheckLifecycle(
      {
        ...writer,
        async update(id, request, signal) {
          await writer.update(id, request, signal);
          throw new Error('completion response lost');
        },
      },
      {
        runId,
        headSha,
        dashboardOrigin: origin,
        existing: { id: checkRunId, status: 'in_progress' },
      },
    );
    await expect(lifecycle.complete(composed)).rejects.toThrow('completion response lost');
    expect(lifecycle.status).toBe('update_uncertain');
    expect(lifecycle.checkRunId).toBe(checkRunId);

    const reconciled = await writer.get(checkRunId);
    expect(reconciled).toEqual({
      id: checkRunId,
      name: AGGREGATE_CHECK_NAME,
      headSha,
      externalId: `run:${runId}`,
      status: 'completed',
      conclusion: composed.check.conclusion,
      detailsUrl,
    });
    const resumed = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      existing: { id: reconciled.id, status: reconciled.status },
    });
    expect(resumed.checkRunId).toBe(checkRunId);
    await expect(resumed.queue()).rejects.toMatchObject({ reason: 'transition' });
    await expect(resumed.start()).rejects.toMatchObject({ reason: 'transition' });
    await expect(resumed.complete(composed)).rejects.toMatchObject({ reason: 'transition' });
    expect(resumed.status).toBe('completed');
    expect(reads).toEqual([checkRunId, checkRunId]);
    expect(calls).toMatchObject([
      {
        kind: 'update',
        id: checkRunId,
        request: {
          status: 'completed',
          conclusion: composed.check.conclusion,
          details_url: detailsUrl,
        },
      },
    ]);
  });

  it('rejects one concurrent step while another is in flight', async () => {
    let release!: () => void;
    const { writer } = fakeWriter();
    const slow: CheckRunWriter = {
      ...writer,
      create: (request, signal) =>
        new Promise<void>((resolve) => (release = resolve)).then(() =>
          writer.create(request, signal),
        ),
    };
    const lifecycle = createAggregateCheckLifecycle(slow, {
      runId,
      headSha,
      dashboardOrigin: origin,
    });
    const first = lifecycle.queue();
    await expect(lifecycle.queue()).rejects.toMatchObject({ reason: 'transition' });
    release();
    await first;
    expect(lifecycle.status).toBe('queued');
  });

  it('validates configuration', () => {
    const { writer } = fakeWriter();
    const base = { runId, headSha, dashboardOrigin: origin };
    expect(() =>
      createAggregateCheckLifecycle(writer, { ...base, headSha: 'A'.repeat(40) }),
    ).toThrow(CheckRunLifecycleError);
    expect(() =>
      createAggregateCheckLifecycle(writer, { ...base, existing: { id: 0, status: 'queued' } }),
    ).toThrow(CheckRunLifecycleError);
    expect(() =>
      createAggregateCheckLifecycle(writer, {
        ...base,
        existing: { id: 1, status: 'bogus' as 'queued' },
      }),
    ).toThrow(CheckRunLifecycleError);
    for (const inherited of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(() =>
        createAggregateCheckLifecycle(writer, {
          ...base,
          existing: { id: 1, status: inherited as 'queued' },
        }),
      ).toThrow('existing check run status is invalid');
    }
  });
});

describe('composer to lifecycle', () => {
  it('completes the check with the composed conclusion and output for the same run', async () => {
    const result = await runMockReview({
      tenantId: 'tenant',
      repository: 'org/repo',
      pullRequestNumber: 1,
      headSha,
      files: [{ path: 'src/a.ts', content: 'function f(x: string) { eval(x); }' }],
    });
    const payload = renderDryRunPayload(result);
    const { writer, calls } = fakeWriter(undefined, payload.runId);
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId: payload.runId,
      headSha: payload.headSha,
      dashboardOrigin: origin,
      existing: { id: 5, status: 'in_progress' },
    });
    const record = await lifecycle.complete(payload);
    expect(record.conclusion).toBe(payload.check.conclusion);
    expect(calls[0]).toMatchObject({
      request: {
        status: 'completed',
        conclusion: payload.check.conclusion,
        output: payload.check.output,
        details_url: `${origin}/dashboard/runs/${payload.runId}`,
      },
    });
    expect(payload.writes).toEqual([]);
  }, 30000);
});

describe('assertCheckRunTransition', () => {
  it('allows only one step forward', () => {
    expect(() => assertCheckRunTransition('queued', 'in_progress')).not.toThrow();
    expect(() => assertCheckRunTransition('in_progress', 'completed')).not.toThrow();
    expect(() => assertCheckRunTransition('queued', 'completed')).toThrow(CheckRunLifecycleError);
    expect(() => assertCheckRunTransition('completed', 'queued')).toThrow(CheckRunLifecycleError);
    expect(() => assertCheckRunTransition('in_progress', 'in_progress')).toThrow(
      CheckRunLifecycleError,
    );
  });
});

describe('dashboardRunUrl', () => {
  it('builds the dashboard run page URL', () => {
    expect(dashboardRunUrl(origin, runId)).toBe(detailsUrl);
    expect(dashboardRunUrl(`${origin}/`, runId)).toBe(detailsUrl);
  });

  it.each([
    'http://app.example.test',
    'https://user:pass@app.example.test',
    'https://app.example.test/base',
    'https://app.example.test?x=1',
    'https://app.example.test#x',
    'https://APP.example.test',
    'not a url',
  ])('rejects the origin %s', (value) => {
    expect(() => dashboardRunUrl(value, runId)).toThrow(CheckRunLifecycleError);
  });

  it.each(['', '..', 'a/b', 'a b', '%2e', 'x'.repeat(129)])('rejects the run id %j', (value) => {
    expect(() => dashboardRunUrl(origin, value)).toThrow(CheckRunLifecycleError);
  });
});

describe('completed check output validation', () => {
  it.each<[string, unknown]>([
    ['empty title', { ...composed.check, output: { ...composed.check.output, title: '' } }],
    ['empty summary', { ...composed.check, output: { ...composed.check.output, summary: '' } }],
    [
      'long ASCII title',
      { ...composed.check, output: { ...composed.check.output, title: 'a'.repeat(256) } },
    ],
    [
      'long Unicode title',
      { ...composed.check, output: { ...composed.check.output, title: '🌱'.repeat(256) } },
    ],
    ...(['title', 'summary', 'text'] as const).map(
      (field) =>
        [
          `NUL in ${field}`,
          { ...composed.check, output: { ...composed.check.output, [field]: 'before\0after' } },
        ] as [string, unknown],
    ),
    [
      'NUL past truncation',
      { ...composed.check, output: { ...composed.check.output, text: `${'x'.repeat(65_536)}\0` } },
    ],
    ['invalid conclusion', { ...composed.check, conclusion: 'made_up' }],
    ['missing output', { ...composed.check, output: undefined }],
    [
      'invalid output type',
      { ...composed.check, output: { ...composed.check.output, summary: 3 } },
    ],
    [
      'unknown output field',
      { ...composed.check, output: { ...composed.check.output, extra: 'x' } },
    ],
  ])('rejects %s before reading or writing the check', async (_label, check) => {
    const { writer, calls, reads } = fakeWriter();
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      existing: { id: 77, status: 'in_progress' },
    });
    await expect(
      lifecycle.complete({ runId, check } as unknown as Pick<DryRunPayload, 'runId' | 'check'>),
    ).rejects.toMatchObject({ reason: 'configuration' });
    expect(reads).toEqual([]);
    expect(calls).toEqual([]);
    expect(lifecycle.status).toBe('in_progress');
    await expect(lifecycle.complete(composed)).resolves.toMatchObject({ status: 'completed' });
  });
});

describe('check request timestamps', () => {
  it.each(['start', 'complete'] as const)(
    'rejects an invalid %s clock before I/O and permits retry',
    async (operation) => {
      const { writer, calls, reads } = fakeWriter();
      let clockValid = false;
      const lifecycle = createAggregateCheckLifecycle(writer, {
        runId,
        headSha,
        dashboardOrigin: origin,
        ...(operation === 'complete'
          ? { existing: { id: 77, status: 'in_progress' as const } }
          : {}),
        now: () => (clockValid ? fixed() : new Date('+010000-01-01T00:00:00.000Z')),
      });
      if (operation === 'start') await lifecycle.queue();
      const previousCalls = calls.length;
      const attempt = () =>
        operation === 'start' ? lifecycle.start() : lifecycle.complete(composed);
      await expect(attempt()).rejects.toMatchObject({ reason: 'configuration' });
      expect(reads).toEqual([]);
      expect(calls).toHaveLength(previousCalls);
      expect(lifecycle.status).toBe(operation === 'start' ? 'queued' : 'in_progress');
      clockValid = true;
      await expect(attempt()).resolves.toMatchObject({
        status: operation === 'start' ? 'in_progress' : 'completed',
      });
    },
  );

  it('accepts 255 Unicode code points in a title and empty optional text', async () => {
    const { writer, calls } = fakeWriter();
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      existing: { id: 77, status: 'in_progress' },
      now: fixed,
    });
    await lifecycle.complete({
      ...composed,
      check: { ...composed.check, output: { title: '🌱'.repeat(255), summary: 'ok', text: '' } },
    });
    expect(calls[0]?.request).toMatchObject({
      status: 'completed',
      output: { title: '🌱'.repeat(255), summary: 'ok', text: '' },
    });
  });
});
