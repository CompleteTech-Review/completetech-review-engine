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
  type ComposedCheck,
} from '../src/check-run.js';
import { renderDryRunPayload, runMockReview } from '../src/index.js';

const headSha = 'a'.repeat(40);
const origin = 'https://app.example.test';
const runId = '0123456789abcdef0123456789abcdef';
const detailsUrl = `${origin}/dashboard/runs/${runId}`;
const fixed = () => new Date('2026-11-17T12:00:00.000Z');

type Call =
  | { kind: 'create'; request: CheckRunCreateRequest }
  | { kind: 'update'; id: number; request: CheckRunUpdateRequest };

function fakeWriter(tamper?: (record: CheckRunRecord) => CheckRunRecord) {
  const calls: Call[] = [];
  const echo = (record: CheckRunRecord) => (tamper ? tamper(record) : record);
  const writer: CheckRunWriter = {
    create(request) {
      calls.push({ kind: 'create', request });
      return Promise.resolve(
        echo({
          id: 77,
          name: request.name,
          headSha: request.head_sha,
          status: 'queued',
          conclusion: null,
          detailsUrl: request.details_url,
        }),
      );
    },
    update(id, request) {
      calls.push({ kind: 'update', id, request });
      return Promise.resolve(
        echo({
          id,
          name: AGGREGATE_CHECK_NAME,
          headSha,
          status: request.status,
          conclusion: request.status === 'completed' ? request.conclusion : null,
          detailsUrl: request.details_url,
        }),
      );
    },
  };
  return { writer, calls };
}

const composed: ComposedCheck = {
  name: AGGREGATE_CHECK_NAME,
  head_sha: headSha,
  conclusion: 'failure',
  output: { title: AGGREGATE_CHECK_NAME, summary: 'Blocking findings', text: 'body' },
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
          output: composed.output,
        },
      },
    ]);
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
    const { writer, calls } = fakeWriter();
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      existing: { id: 9, status: 'in_progress' },
    });
    await lifecycle.complete(composed);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ kind: 'update', id: 9 });
  });

  it('keeps the previous state when the writer fails, so the step can be retried', async () => {
    const { writer } = fakeWriter();
    let failures = 1;
    const flaky: CheckRunWriter = {
      create: (request, signal) =>
        failures-- > 0 ? Promise.reject(new Error('network')) : writer.create(request, signal),
      update: writer.update,
    };
    const lifecycle = createAggregateCheckLifecycle(flaky, {
      runId,
      headSha,
      dashboardOrigin: origin,
    });
    await expect(lifecycle.queue()).rejects.toThrow('network');
    expect(lifecycle.status).toBe('unstarted');
    await lifecycle.queue();
    expect(lifecycle.status).toBe('queued');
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
    expect(lifecycle.status).toBe('unstarted');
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
    expect(lifecycle.status).toBe('queued');
  });

  it.each([
    ['a different conclusion', (r: CheckRunRecord) => ({ ...r, conclusion: 'success' })],
    ['a missing conclusion', (r: CheckRunRecord) => ({ ...r, conclusion: null })],
  ])('rejects a completed response with %s without advancing', async (_label, tamper) => {
    let tampered = false;
    const { writer } = fakeWriter((record) => {
      if (record.status !== 'completed' || tampered) return record;
      tampered = true;
      return tamper(record);
    });
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      existing: { id: 9, status: 'in_progress' },
    });
    await expect(lifecycle.complete(composed)).rejects.toMatchObject({ reason: 'response' });
    expect(lifecycle.status).toBe('in_progress');
    await expect(lifecycle.complete(composed)).resolves.toMatchObject({
      status: 'completed',
      conclusion: 'failure',
    });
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
      lifecycle.complete({ ...composed, head_sha: 'c'.repeat(40) }),
    ).rejects.toMatchObject({ reason: 'configuration' });
    await expect(lifecycle.complete({ ...composed, name: 'Other' })).rejects.toMatchObject({
      reason: 'configuration',
    });
    expect(lifecycle.status).toBe('in_progress');
  });

  it('rejects one concurrent step while another is in flight', async () => {
    let release!: () => void;
    const { writer } = fakeWriter();
    const slow: CheckRunWriter = {
      create: (request, signal) =>
        new Promise<void>((resolve) => (release = resolve)).then(() =>
          writer.create(request, signal),
        ),
      update: writer.update,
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
    const { writer, calls } = fakeWriter();
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId: payload.runId,
      headSha: payload.headSha,
      dashboardOrigin: origin,
      existing: { id: 5, status: 'in_progress' },
    });
    const record = await lifecycle.complete(payload.check);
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
