import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckRunBinding } from '@ctr/github-app';
import { AGGREGATE_CHECK_NAME, createAggregateCheckLifecycle } from '@ctr/review';

vi.mock('../../github-app/src/app-auth.js', () => ({
  createAppJwt: async () => 'synthetic.app.jwt',
}));

const head = 'b'.repeat(40);
const detailsUrl = 'https://app.example.test/dashboard/runs/rate-replay';
const output = { title: 'Review complete', summary: 'Replay', text: 'Controlled replay.' };
const annotations = Array.from({ length: 101 }, (_, index) => ({
  path: 'src/rate.ts',
  start_line: index + 1,
  end_line: index + 1,
  annotation_level: 'warning' as const,
  message: `Finding ${index + 1}`,
}));

type Call = {
  installationId: number;
  method: string;
  path: string;
  at: number;
  body?: Record<string, unknown>;
};

const binding: CheckRunBinding = {
  app: 'review',
  appId: 900,
  installationId: 42,
  repositoryId: 123,
  owner: 'owner',
  repo: 'repo',
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-30T12:00:00.000Z'));
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('aggregate annotation Retry-After replay with the installation write queue', () => {
  it('keeps an accepted first batch, blocks uncertain replay, cancels a paused write, and isolates another installation', async () => {
    const { createCheckRunClientInternal } = await import(
      new URL('../../github-app/src/check-client.js', import.meta.url).href
    );
    const { createWriteQueue } = await import(
      new URL('../../github-app/src/write-queue.js', import.meta.url).href
    );
    const calls: Call[] = [];
    const accepted: unknown[] = [];
    const attempts: unknown[][] = [];
    const queue = createWriteQueue({ now: () => Date.now() });
    const transport: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const authorization = new Headers(init?.headers).get('authorization');
      const callBinding =
        authorization === 'Bearer synthetic-43' || url.pathname.includes('/installations/43/')
          ? 43
          : 42;
      const method = init?.method ?? 'GET';
      const body = init?.body
        ? (JSON.parse(String(init.body)) as Record<string, unknown>)
        : undefined;
      calls.push({
        installationId: callBinding,
        method,
        path: url.pathname,
        at: Date.now(),
        ...(body ? { body } : {}),
      });

      if (url.pathname.endsWith('/access_tokens')) {
        return Response.json(
          {
            token: `synthetic-${callBinding}`,
            expires_at: new Date(Date.now() + 3_600_000).toISOString(),
            permissions: body?.permissions,
            repositories: [{ id: 123 }],
          },
          { status: 201 },
        );
      }
      if (method === 'POST' && url.pathname.endsWith('/check-runs')) {
        return Response.json(
          {
            ...body,
            id: callBinding === 42 ? 5001 : 5002,
            conclusion: null,
            app: { id: 900 },
          },
          { status: 201 },
        );
      }
      if (method === 'GET') {
        return Response.json({
          id: 5001,
          name: AGGREGATE_CHECK_NAME,
          head_sha: head,
          external_id: 'run:rate-replay',
          status: 'in_progress',
          conclusion: null,
          details_url: detailsUrl,
          output: { annotations_count: accepted.length },
          app: { id: 900 },
        });
      }
      const requestOutput = body?.output as { annotations?: unknown[] } | undefined;
      if (requestOutput?.annotations) {
        attempts.push(requestOutput.annotations);
        if (attempts.length === 1) {
          accepted.push(...requestOutput.annotations);
          return Response.json({
            id: 5001,
            name: AGGREGATE_CHECK_NAME,
            head_sha: head,
            external_id: 'run:rate-replay',
            status: 'in_progress',
            conclusion: null,
            details_url: detailsUrl,
            output: { annotations_count: accepted.length },
            app: { id: 900 },
          });
        }
        return Response.json({}, { status: 429, headers: { 'Retry-After': '5' } });
      }
      return Response.json({
        id: callBinding === 42 ? 5001 : 5002,
        name: AGGREGATE_CHECK_NAME,
        head_sha: head,
        external_id: `run:${callBinding}`,
        status: 'queued',
        conclusion: null,
        details_url: detailsUrl,
        app: { id: 900 },
      });
    };
    const env = {
      CTR_REVIEW_APP_CLIENT_ID: 'synthetic',
      CTR_REVIEW_APP_PRIVATE_KEY_PATH: '/synthetic/key',
    };
    const client = createCheckRunClientInternal(binding, env, transport, queue);
    const other = createCheckRunClientInternal(
      { ...binding, installationId: 43 },
      env,
      transport,
      queue,
    );
    const aggregate = createAggregateCheckLifecycle(client, {
      runId: 'rate-replay',
      headSha: head,
      dashboardOrigin: 'https://app.example.test',
      existing: { id: 5001, status: 'in_progress' },
      now: () => new Date(Date.now()),
    });
    let completionSettled = false;
    const completion = aggregate
      .complete({
        runId: 'rate-replay',
        check: {
          name: AGGREGATE_CHECK_NAME,
          head_sha: head,
          status: 'completed',
          conclusion: 'success',
          output,
        },
        annotations,
      })
      .catch((error: unknown) => error)
      .finally(() => {
        completionSettled = true;
      });

    for (let step = 0; step < 20 && !completionSettled; step++)
      await vi.advanceTimersByTimeAsync(1_000);
    expect(await completion).toMatchObject({ reason: 'http', status: 429, retryAfterSeconds: 5 });
    expect(aggregate.status).toBe('update_uncertain');
    expect(accepted).toEqual(annotations.slice(0, 50));
    expect(attempts.map((batch) => batch.length)).toEqual([50, 50]);

    const callsAtThrottle = calls.length;
    await expect(
      aggregate.complete({
        runId: 'rate-replay',
        check: {
          name: AGGREGATE_CHECK_NAME,
          head_sha: head,
          status: 'completed',
          conclusion: 'success',
          output,
        },
        annotations,
      }),
    ).rejects.toThrow('check run update requires reconciliation');
    expect(calls).toHaveLength(callsAtThrottle);

    const controller = new AbortController();
    const cancelled = client
      .create(
        {
          name: 'cancelled queued write',
          head_sha: head,
          status: 'queued',
          external_id: 'cancelled',
          details_url: detailsUrl,
        },
        controller.signal,
      )
      .catch((error: unknown) => error);
    const independent = other
      .create({
        name: 'independent install write',
        head_sha: head,
        status: 'queued',
        external_id: 'independent',
        details_url: detailsUrl,
      })
      .catch((error: unknown) => error);
    const retryAfter = client
      .create({
        name: 'write after Retry-After',
        head_sha: head,
        status: 'queued',
        external_id: 'after-retry-after',
        details_url: detailsUrl,
      })
      .catch((error: unknown) => error);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    await expect(cancelled).resolves.toMatchObject({ reason: 'cancelled' });
    const throttleAt = calls.findLast(
      (call) => call.method === 'PATCH' && call.path.endsWith('/check-runs/5001'),
    )!.at;
    const delayedCall = calls.find((call) => call.body?.external_id === 'after-retry-after');
    expect(delayedCall).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(independent).resolves.toMatchObject({ id: 5002 });
    expect(calls.find((call) => call.body?.external_id === 'after-retry-after')).toBeUndefined();
    await vi.advanceTimersByTimeAsync(3_999);
    expect(calls.find((call) => call.body?.external_id === 'after-retry-after')).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await expect(retryAfter).resolves.toMatchObject({ externalId: 'after-retry-after' });
    expect(
      calls.find((call) => call.body?.external_id === 'after-retry-after')!.at - throttleAt,
    ).toBeGreaterThanOrEqual(5_000);
    expect(
      calls.filter(
        (call) =>
          call.installationId === 43 && call.method === 'POST' && call.path.endsWith('/check-runs'),
      ),
    ).toHaveLength(1);
    expect(
      calls.filter((call) => call.installationId === 42 && call.body?.external_id === 'cancelled'),
    ).toHaveLength(0);
    expect(accepted).toEqual(annotations.slice(0, 50));

    client.close();
    other.close();
  }, 30_000);
});
