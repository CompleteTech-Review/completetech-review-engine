import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  CheckRunError,
  createCheckRunClientInternal,
  type CheckRunCreate,
  type CheckRunUpdate,
} from '../src/check-client.js';

import { createWriteQueue } from '../src/write-queue.js';

// Loopback only: the test transport rewrites the origin to a local server. Native fetch,
// HTTP framing and status handling are real; no product credential or GitHub host is used.
const head = 'a'.repeat(40);
const detailsUrl = 'https://app.example.test/dashboard/runs/run-1';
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
  dir = await mkdtemp(join(tmpdir(), 'ctr-check-client-'));
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  });
  await writeFile(join(dir, 'key.pem'), key);
  env = {
    CTR_REVIEW_APP_CLIENT_ID: 'Iv1.review',
    CTR_REVIEW_APP_PRIVATE_KEY_PATH: join(dir, 'key.pem'),
  };
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

type Seen = { method: string; path: string; authorization: string | undefined; body: unknown };
type Handler = (
  seen: Seen,
  response: ServerResponse,
  state: Record<string, unknown>,
) => void | boolean;

const token = (permissions: Record<string, string> = { checks: 'write', metadata: 'read' }) => ({
  token: 'synthetic-installation-token',
  expires_at: new Date(Date.now() + 3600000).toISOString(),
  permissions,
  repositories: [{ id: 123 }],
});

async function loopback(override?: Handler) {
  const requests: Seen[] = [];
  const state: Record<string, unknown> = {};
  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    let raw = '';
    for await (const chunk of request) raw += String(chunk);
    const seen: Seen = {
      method: request.method!,
      path: request.url!,
      authorization: request.headers.authorization,
      body: raw ? (JSON.parse(raw) as unknown) : undefined,
    };
    requests.push(seen);
    response.setHeader('Content-Type', 'application/json');
    if (override?.(seen, response, state) === true) return;
    if (seen.path === '/app/installations/42/access_tokens') {
      response.writeHead(201).end(JSON.stringify(token()));
      return;
    }
    const body = seen.body as Record<string, unknown>;
    if (seen.method === 'POST' && seen.path === '/repos/owner/repo/check-runs') {
      Object.assign(state, body, { id: 5001, conclusion: null });
      response.writeHead(201);
    } else if (seen.method === 'PATCH' && seen.path === '/repos/owner/repo/check-runs/5001') {
      Object.assign(state, body);
      response.writeHead(200);
    } else if (seen.method === 'GET' && seen.path === '/repos/owner/repo/check-runs/5001') {
      response.writeHead(200);
    } else {
      response.writeHead(404).end('{}');
      return;
    }
    response.end(JSON.stringify({ ...state, app: { id: 900 }, html_url: 'https://github.com/x' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanup.push(() => new Promise((resolve) => server.close(() => resolve())));
  const { port } = server.address() as { port: number };
  const transport: typeof fetch = (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe('https://api.github.com');
    return fetch(`http://127.0.0.1:${port}${url.pathname}${url.search}`, init);
  };
  return {
    requests,
    client: createCheckRunClientInternal(
      binding,
      env,
      transport,
      createWriteQueue({
        limits: {
          minIntervalMs: 0,
          buckets: [{ capacity: 1000, refillPerMs: 1 }],
          maxQueuedPerInstallation: 1000,
        },
      }),
    ),
  };
}

const create: CheckRunCreate = {
  name: 'CompleteTech Review',
  head_sha: head,
  status: 'queued',
  external_id: 'run:run-1',
  details_url: detailsUrl,
};
const inProgress: CheckRunUpdate = {
  status: 'in_progress',
  started_at: '2026-11-17T12:00:00.000Z',
  details_url: detailsUrl,
};
const completed: CheckRunUpdate = {
  status: 'completed',
  conclusion: 'success',
  completed_at: '2026-11-17T12:01:00.000Z',
  details_url: detailsUrl,
  output: { title: 'CompleteTech Review', summary: 'No blocking findings', text: 'body' },
};

describe('check-run client over loopback HTTP', () => {
  it('creates a queued check, then moves it to in_progress and completed', async () => {
    const { client, requests } = await loopback();
    expect(await client.create(create)).toEqual({
      id: 5001,
      name: 'CompleteTech Review',
      headSha: head,
      externalId: create.external_id,
      status: 'queued',
      conclusion: null,
      detailsUrl,
    });
    expect(await client.get(5001)).toMatchObject({ id: 5001, externalId: create.external_id });
    expect((await client.update(5001, inProgress)).status).toBe('in_progress');
    expect(await client.update(5001, completed)).toMatchObject({
      status: 'completed',
      conclusion: 'success',
      detailsUrl,
    });
    client.close();
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      'POST /app/installations/42/access_tokens',
      'POST /repos/owner/repo/check-runs',
      'GET /repos/owner/repo/check-runs/5001',
      'PATCH /repos/owner/repo/check-runs/5001',
      'PATCH /repos/owner/repo/check-runs/5001',
    ]);
    expect(requests[0]!.body).toEqual({
      repository_ids: [123],
      permissions: { checks: 'write' },
    });
    expect(requests[0]!.authorization).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    expect(
      requests.slice(1).every((r) => r.authorization === 'Bearer synthetic-installation-token'),
    ).toBe(true);
    expect(requests[1]!.body).toEqual(create);
    expect(requests[2]!.body).toBeUndefined();
    expect(requests[3]!.body).toEqual(inProgress);
    expect(requests[4]!.body).toEqual(completed);
  });

  it.each([
    ['broader permissions', { checks: 'write', contents: 'read' }],
    ['read-only checks', { checks: 'read' }],
  ])('rejects an installation token with %s', async (_label, permissions) => {
    const { client, requests } = await loopback((seen, response) => {
      if (seen.path.endsWith('/access_tokens')) {
        response.writeHead(201).end(JSON.stringify(token(permissions)));
        return true;
      }
    });
    await expect(client.create(create)).rejects.toMatchObject({ reason: 'response' });
    expect(requests).toHaveLength(1);
  });

  it('reports the HTTP status and Retry-After of a rejected write', async () => {
    const { client } = await loopback((seen, response) => {
      if (seen.path === '/repos/owner/repo/check-runs') {
        response.writeHead(429, { 'Retry-After': '30' }).end('{}');
        return true;
      }
    });
    const error = await client.create(create).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CheckRunError);
    expect(error).toMatchObject({ reason: 'http', status: 429, retryAfterSeconds: 30 });
  });

  it.each([
    ['another App', { app: { id: 1 } }],
    ['another head', { head_sha: 'b'.repeat(40) }],
    ['completed without a conclusion', { status: 'completed', conclusion: null }],
    ['an unknown status', { status: 'waiting' }],
    ['a non-https details URL', { details_url: 'http://app.example.test/' }],
    ['another name', { name: 'Other' }],
    ['another run marker', { external_id: 'run:other' }],
    ['another status', { status: 'in_progress' }],
    ['another details URL', { details_url: 'https://elsewhere.example.test/dashboard/runs/x' }],
  ])('rejects a create response from %s', async (_label, patch) => {
    const { client } = await loopback((seen, response) => {
      if (seen.path === '/repos/owner/repo/check-runs') {
        response.writeHead(201).end(
          JSON.stringify({
            id: 5001,
            app: { id: 900 },
            name: create.name,
            external_id: create.external_id,
            head_sha: head,
            status: 'queued',
            conclusion: null,
            details_url: detailsUrl,
            ...patch,
          }),
        );
        return true;
      }
    });
    await expect(client.create(create)).rejects.toMatchObject({ reason: 'response' });
  });

  it.each([
    ['another App', { app: { id: 1 } }],
    ['another ID', { id: 5002 }],
    ['a missing run marker', { external_id: null }],
  ])('rejects a read response with %s', async (_label, patch) => {
    const { client, requests } = await loopback((seen, response, state) => {
      if (seen.method === 'GET') {
        response.writeHead(200).end(JSON.stringify({ ...state, app: { id: 900 }, ...patch }));
        return true;
      }
    });
    await client.create(create);
    await expect(client.get(5001)).rejects.toMatchObject({ reason: 'response' });
    expect(requests.at(-1)?.method).toBe('GET');
  });

  it('rejects an update response for another check id', async () => {
    const { client } = await loopback((seen, response) => {
      if (seen.method === 'PATCH') {
        response.writeHead(200).end(
          JSON.stringify({
            id: 5002,
            app: { id: 900 },
            name: create.name,
            external_id: create.external_id,
            head_sha: head,
            status: 'in_progress',
            conclusion: null,
            details_url: detailsUrl,
          }),
        );
        return true;
      }
    });
    await expect(client.update(5001, inProgress)).rejects.toMatchObject({ reason: 'response' });
  });

  it.each([
    ['a different conclusion', completed, { conclusion: 'failure' }],
    ['another status', completed, { status: 'in_progress', conclusion: null }],
    ['another details URL', completed, { details_url: 'https://elsewhere.example.test/x' }],
    ['another in_progress details URL', inProgress, { details_url: 'https://elsewhere.test/x' }],
    ['a conclusion while in progress', inProgress, { status: 'completed', conclusion: 'success' }],
  ])('rejects an update response with %s', async (_label, request, patch) => {
    const { client } = await loopback((seen, response, state) => {
      if (seen.method === 'PATCH') {
        Object.assign(state, seen.body as Record<string, unknown>);
        response.writeHead(200).end(
          JSON.stringify({
            id: 5001,
            app: { id: 900 },
            name: create.name,
            external_id: create.external_id,
            head_sha: head,
            conclusion: null,
            ...state,
            ...patch,
          }),
        );
        return true;
      }
    });
    await expect(client.update(5001, request)).rejects.toMatchObject({ reason: 'response' });
  });

  it('does not follow redirects', async () => {
    const { client, requests } = await loopback((seen, response) => {
      if (seen.path === '/repos/owner/repo/check-runs') {
        response.writeHead(302, { Location: '/elsewhere' }).end();
        return true;
      }
    });
    await expect(client.create(create)).rejects.toMatchObject({ reason: 'http', status: 302 });
    expect(requests.some((r) => r.path === '/elsewhere')).toBe(false);
  });

  it('rejects invalid requests before any network call', async () => {
    const { client, requests } = await loopback();
    await expect(client.create({ ...create, head_sha: 'short' })).rejects.toMatchObject({
      reason: 'request',
    });
    await expect(
      client.create({ ...create, details_url: 'http://app.example.test/' }),
    ).rejects.toMatchObject({ reason: 'request' });
    await expect(client.update(0, inProgress)).rejects.toMatchObject({ reason: 'request' });
    await expect(
      client.update(5001, { ...inProgress, started_at: 'yesterday' }),
    ).rejects.toMatchObject({ reason: 'request' });
    await expect(
      client.update(5001, {
        ...completed,
        output: { ...completed.output, text: 'x'.repeat(65536) },
      } as CheckRunUpdate),
    ).rejects.toMatchObject({ reason: 'request' });
    await expect(
      client.update(5001, { ...completed, conclusion: 'stale' } as unknown as CheckRunUpdate),
    ).rejects.toMatchObject({ reason: 'request' });
    expect(requests).toHaveLength(0);
  });

  it('honours cancellation and close', async () => {
    const { client, requests } = await loopback();
    const controller = new AbortController();
    controller.abort();
    await expect(client.create(create, controller.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    client.close();
    await expect(client.create(create)).rejects.toMatchObject({ reason: 'closed' });
    expect(requests).toHaveLength(0);
  });

  it('rejects an invalid binding', () => {
    expect(() => createCheckRunClientInternal({ ...binding, appId: 0 }, env)).toThrow(
      CheckRunError,
    );
    expect(() => createCheckRunClientInternal({ ...binding, owner: '..' }, env)).toThrow(
      CheckRunError,
    );
  });
});
