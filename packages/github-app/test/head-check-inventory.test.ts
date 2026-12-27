import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCheckRunClientInternal } from '../src/check-client.js';
import { createWriteQueue } from '../src/write-queue.js';

const head = 'a'.repeat(40);
const binding = {
  app: 'review' as const,
  appId: 900,
  installationId: 42,
  repositoryId: 123,
  owner: 'owner',
  repo: 'repo',
};
let dir: string;
let env: NodeJS.ProcessEnv;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'inventory-'));
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  });
  await writeFile(join(dir, 'key.pem'), key);
  env = {
    CTR_REVIEW_APP_CLIENT_ID: 'Iv1.test',
    CTR_REVIEW_APP_PRIVATE_KEY_PATH: join(dir, 'key.pem'),
  };
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});
const run = (id: number) => ({
  id,
  app: { id: 88 },
  name: `check ${id}`,
  head_sha: head,
  status: 'queued',
  conclusion: null,
  output: { text: 'raw log' },
});
function setup(handler: (page: number, signal: AbortSignal) => Response | Promise<Response>) {
  const requests: { method: string; path: string; body?: unknown }[] = [];
  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    requests.push({
      method: init?.method ?? '',
      path: url.pathname + url.search,
      ...(init?.body ? { body: JSON.parse(String(init.body)) as unknown } : {}),
    });
    if (url.pathname.includes('access_tokens'))
      return Response.json(
        {
          token: 'synthetic-token',
          expires_at: new Date(Date.now() + 3600000).toISOString(),
          permissions: { checks: 'read' },
          repositories: [{ id: 123 }],
        },
        { status: 201 },
      );
    return handler(Number(url.searchParams.get('page')), init!.signal as AbortSignal);
  };
  const queue = createWriteQueue({
    limits: {
      minIntervalMs: 0,
      buckets: [{ capacity: 1000, refillPerMs: 1 }],
      maxQueuedPerInstallation: 100,
    },
  });
  const client = createCheckRunClientInternal(binding, env, transport, queue);
  return {
    client,
    requests,
    list: (sha = head, signal?: AbortSignal) => client.listHeadCheckRuns!(sha, signal),
  };
}

describe('head check inventory', () => {
  it('reads all pages with read-only repository credentials and projects only matching metadata', async () => {
    const { list, requests } = setup((page) =>
      Response.json({
        total_count: 101,
        check_runs:
          page === 1
            ? Array.from({ length: 100 }, (_, i) => run(i + 1))
            : [{ ...run(101), status: 'completed', conclusion: 'success' }],
      }),
    );
    const result = await list();
    expect(result.runs).toHaveLength(101);
    expect(result.runs[0]).toEqual({
      id: 1,
      appId: 88,
      name: 'check 1',
      headSha: head,
      status: 'queued',
      conclusion: null,
    });
    expect(result.runs[100]).toMatchObject({ status: 'completed', conclusion: 'success' });
    expect(JSON.stringify(result)).not.toMatch(/synthetic-token|raw log/);
    expect(requests[0]?.body).toEqual({ repository_ids: [123], permissions: { checks: 'read' } });
    expect(
      requests.slice(1).every((r) => r.method === 'GET' && r.path.includes('filter=all')),
    ).toBe(true);
  });
  it('distinguishes complete empty results', async () => {
    const { list } = setup(() => Response.json({ total_count: 0, check_runs: [] }));
    expect(await list()).toMatchObject({ headSha: head, runs: [] });
  });
  it('retains pending runs and rejects oversized responses', async () => {
    const pending = setup(() =>
      Response.json({ total_count: 1, check_runs: [{ ...run(1), status: 'pending' }] }),
    );
    expect((await pending.list()).runs[0]).toMatchObject({ status: 'pending', conclusion: null });
    const oversized = setup(() => new Response('x'.repeat(1024 * 1024 + 1)));
    await expect(oversized.list()).rejects.toMatchObject({ reason: 'response' });
  });
  it.each([
    ['stale head', { total_count: 1, check_runs: [{ ...run(1), head_sha: 'b'.repeat(40) }] }],
    ['bad app', { total_count: 1, check_runs: [{ ...run(1), app: null }] }],
    ['bad status', { total_count: 1, check_runs: [{ ...run(1), status: 'completed' }] }],
    ['short page', { total_count: 2, check_runs: [run(1)] }],
    [
      'conflicting duplicate',
      { total_count: 2, check_runs: [run(1), { ...run(1), name: 'other' }] },
    ],
  ])('rejects %s', async (_label, payload) => {
    const { list } = setup(() => Response.json(payload));
    await expect(list()).rejects.toMatchObject({ reason: 'response' });
  });
  it('rejects changing counts and distinguishes the pagination cap', async () => {
    const changed = setup((page) =>
      Response.json({
        total_count: page === 1 ? 101 : 102,
        check_runs: page === 1 ? Array.from({ length: 100 }, (_, i) => run(i + 1)) : [run(101)],
      }),
    );
    await expect(changed.list()).rejects.toMatchObject({ reason: 'response' });
    const capped = setup(() => Response.json({ total_count: 1001, check_runs: [] }));
    await expect(capped.list()).rejects.toMatchObject({ reason: 'truncated' });
  });
  it('rejects malformed requests without any network activity, and propagates denial', async () => {
    const denied = setup(() => new Response('secret', { status: 403 }));
    await expect(denied.list('bad')).rejects.toMatchObject({ reason: 'request' });
    expect(denied.requests).toEqual([]);
    await expect(denied.list()).rejects.toMatchObject({ reason: 'http', status: 403 });
  });
  it('honors abort during a page and a pre-aborted request', async () => {
    const controller = new AbortController();
    const client = setup(
      (_page, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          controller.abort();
        }),
    );
    await expect(client.list(head, controller.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    const pre = setup(() => Response.json({}));
    await expect(pre.list(head, controller.signal)).rejects.toMatchObject({ reason: 'cancelled' });
    expect(pre.requests).toEqual([]);
  });
});
