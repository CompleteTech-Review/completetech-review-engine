import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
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
) => void | boolean | Promise<void | boolean>;

const token = (permissions: Record<string, string> = { checks: 'write', metadata: 'read' }) => ({
  token: 'synthetic-installation-token',
  expires_at: new Date(Date.now() + 3600000).toISOString(),
  permissions,
  repositories: [{ id: 123 }],
});

async function loopback(override?: Handler) {
  const requests: Seen[] = [];
  const state: Record<string, unknown> = {};
  const savedAnnotations: unknown[] = [];
  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    request.setEncoding('utf8');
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
    if ((await override?.(seen, response, state)) === true) return;
    if (seen.path === '/app/installations/42/access_tokens') {
      response.writeHead(201).end(JSON.stringify(token()));
      return;
    }
    const body = seen.body as Record<string, unknown>;
    if (seen.method === 'POST' && seen.path === '/repos/owner/repo/check-runs') {
      savedAnnotations.length = 0;
      Object.assign(state, body, { id: 5001, conclusion: null, output: { annotations_count: 0 } });
      response.writeHead(201);
    } else if (seen.method === 'PATCH' && seen.path === '/repos/owner/repo/check-runs/5001') {
      Object.assign(state, body);
      if (body.output) {
        const { annotations = [], ...output } = body.output as { annotations?: unknown[] };
        savedAnnotations.push(...annotations);
        state.output = { ...output, annotations_count: savedAnnotations.length };
      }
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
  const queue = createWriteQueue({
    limits: {
      minIntervalMs: 0,
      buckets: [{ capacity: 1000, refillPerMs: 1 }],
      maxQueuedPerInstallation: 1000,
    },
  });
  return {
    requests,
    queue,
    savedAnnotations,
    client: createCheckRunClientInternal(binding, env, transport, queue),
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

describe('reading check annotations from other apps', () => {
  function mintReadToken(seen: Seen, response: ServerResponse) {
    if (seen.path !== '/app/installations/42/access_tokens') return false;
    response.writeHead(201).end(JSON.stringify(token({ checks: 'read', metadata: 'read' })));
    return true;
  }

  it('rejects a write credential for an annotation read', async () => {
    const { client, requests } = await loopback();
    await expect(client.readAnnotations(5001, head)).rejects.toMatchObject({ reason: 'response' });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.body).toEqual({ repository_ids: [123], permissions: { checks: 'read' } });
  });

  it('keeps annotation credentials separate from the publisher on the same installation', async () => {
    const { client, requests } = await loopback((seen, response) => {
      if (seen.path === '/app/installations/42/access_tokens') {
        const { checks } = (seen.body as { permissions: { checks: string } }).permissions;
        response
          .writeHead(201)
          .end(JSON.stringify({ ...token({ checks }), token: 'scoped-' + checks }));
        return true;
      }
      if (seen.method === 'GET' && seen.path.endsWith('/5002')) {
        response.end(
          JSON.stringify({
            id: 5002,
            head_sha: head,
            status: 'completed',
            app: { id: 77 },
            output: { annotations_count: 0 },
          }),
        );
        return true;
      }
      return false;
    });
    await client.create(create);
    await client.readAnnotations(5002, head);
    await client.update(5001, inProgress);
    expect(
      requests.filter((r) => r.path.startsWith('/repos/')).map((r) => r.authorization),
    ).toEqual([
      'Bearer scoped-write',
      'Bearer scoped-read',
      'Bearer scoped-read',
      'Bearer scoped-write',
    ]);
    expect(requests.filter((r) => r.path.includes('/access_tokens'))).toHaveLength(2);
  });

  it('invalidates only the annotation credential after a read returns 401', async () => {
    let readMints = 0;
    const { client, requests } = await loopback((seen, response) => {
      if (seen.path === '/app/installations/42/access_tokens') {
        const { checks } = (seen.body as { permissions: { checks: string } }).permissions;
        if (checks !== 'read') return false;
        response
          .writeHead(201)
          .end(JSON.stringify({ ...token({ checks }), token: 'read-' + ++readMints }));
        return true;
      }
      if (seen.method === 'GET' && seen.path.endsWith('/5002')) {
        if (seen.authorization === 'Bearer read-1') response.writeHead(401).end('{}');
        else
          response.end(
            JSON.stringify({
              id: 5002,
              head_sha: head,
              status: 'completed',
              app: { id: 77 },
              output: { annotations_count: 0 },
            }),
          );
        return true;
      }
      return false;
    });
    await client.create(create);
    await expect(client.readAnnotations(5002, head)).rejects.toMatchObject({ reason: 'http' });
    expect(readMints).toBe(1);
    await client.update(5001, inProgress);
    await client.readAnnotations(5002, head);
    expect(readMints).toBe(2);
    expect(requests.filter((r) => r.path.includes('/access_tokens'))).toHaveLength(3);
    expect(requests.filter((r) => r.method === 'GET').map((r) => r.authorization)).toEqual([
      'Bearer read-1',
      'Bearer read-2',
      'Bearer read-2',
    ]);
  });

  it('reads bounded pages for the admitted repository and head with app attribution', async () => {
    const annotation = {
      path: 'src/a.ts',
      start_line: 1,
      end_line: 1,
      annotation_level: 'warning',
      message: 'diagnostic',
    };
    const { client, requests } = await loopback((seen, response) => {
      if (mintReadToken(seen, response)) return true;
      if (seen.path === '/repos/owner/repo/check-runs/5001') {
        response.end(
          JSON.stringify({
            id: 5001,
            head_sha: head,
            status: 'completed',
            app: { id: 77 },
            output: { annotations_count: 101 },
          }),
        );
        return true;
      }
      if (seen.path.startsWith('/repos/owner/repo/check-runs/5001/annotations?')) {
        response.end(
          JSON.stringify(seen.path.endsWith('page=1') ? Array(100).fill(annotation) : [annotation]),
        );
        return true;
      }
      return false;
    });
    const result = await client.readAnnotations(5001, head);
    expect(result).toMatchObject({
      installationId: 42,
      repositoryId: 123,
      headSha: head,
      appId: 77,
      checkRunId: 5001,
    });
    expect(result.annotations).toHaveLength(101);
    expect(requests[0]?.body).toEqual({ repository_ids: [123], permissions: { checks: 'read' } });
    expect(requests.filter((r) => r.method === 'POST')).toHaveLength(1);
    expect(requests.filter((r) => r.path.includes('/annotations?'))).toHaveLength(2);
  });
  it('rejects mismatched head, incomplete pages and changed metadata', async () => {
    for (const scenario of ['head', 'page', 'changed']) {
      let reads = 0;
      const { client } = await loopback((seen, response) => {
        if (mintReadToken(seen, response)) return true;
        if (seen.path === '/repos/owner/repo/check-runs/5001') {
          reads++;
          response.end(
            JSON.stringify({
              id: 5001,
              head_sha: scenario === 'head' ? 'b'.repeat(40) : head,
              status: 'completed',
              app: { id: scenario === 'changed' && reads > 1 ? 78 : 77 },
              output: { annotations_count: 1 },
            }),
          );
          return true;
        }
        if (seen.path.includes('/annotations?')) {
          response.end(JSON.stringify(scenario === 'page' ? [] : [{}]));
          return true;
        }
        return false;
      });
      await expect(client.readAnnotations(5001, head)).rejects.toMatchObject({
        reason: 'response',
      });
    }
  });
});

describe('publishing check annotations', () => {
  const annotations = Array.from({ length: 101 }, (_, i) => ({
    path: 'src/example.ts',
    start_line: i + 1,
    end_line: i + 1,
    annotation_level: 'warning' as const,
    message: `finding ${i}`,
  }));

  it('appends ordered batches of at most 50 to the same check', async () => {
    const { client, requests, savedAnnotations } = await loopback();
    await client.create(create);
    await client.update(5001, inProgress);
    const previous = { ...annotations[0]!, message: 'previous finding' };
    await client.appendAnnotations(5001, completed.output, [previous]);
    const start = requests.length;
    await client.appendAnnotations(5001, completed.output, annotations);
    const patches = requests.slice(start).filter((r) => r.method === 'PATCH');
    const outputs = patches.map((r) => (r.body as { output: { annotations: unknown[] } }).output);
    expect(outputs.map((output) => output.annotations.length)).toEqual([50, 50, 1]);
    expect(outputs.flatMap((output) => output.annotations)).toEqual(annotations);
    expect(patches.every((r) => r.path.endsWith('/5001'))).toBe(true);
    await client.update(5001, completed);
    expect(savedAnnotations).toEqual([previous, ...annotations]);
  });

  it.each([undefined, -1, 0.5, '0', Number.MAX_SAFE_INTEGER])(
    'refuses to dispatch a batch when the starting count is %s',
    async (count) => {
      const { client, requests } = await loopback((seen, response, state) => {
        if (seen.method === 'GET') {
          response
            .writeHead(200)
            .end(
              JSON.stringify({ ...state, app: { id: 900 }, output: { annotations_count: count } }),
            );
          return true;
        }
      });
      await client.create(create);
      await client.update(5001, inProgress);
      const start = requests.length;
      await expect(
        client.appendAnnotations(5001, completed.output, annotations),
      ).rejects.toMatchObject({ reason: 'response' });
      expect(requests.slice(start).map((request) => request.method)).toEqual(['GET']);
      await expect(client.update(5001, completed)).resolves.toMatchObject({ status: 'completed' });
    },
  );

  it.each([
    { batch: 1, count: 0 },
    { batch: 1, count: 51 },
    { batch: 2, count: undefined },
  ])(
    'stops writes when batch $batch acknowledges an annotation count of $count',
    async ({ batch, count }) => {
      let batches = 0;
      const { client, requests } = await loopback((seen, response, state) => {
        if (
          seen.method === 'PATCH' &&
          (seen.body as { output?: { annotations?: unknown[] } }).output?.annotations &&
          ++batches === batch
        ) {
          response
            .writeHead(200)
            .end(
              JSON.stringify({ ...state, app: { id: 900 }, output: { annotations_count: count } }),
            );
          return true;
        }
      });
      await client.create(create);
      await client.update(5001, inProgress);
      const start = requests.length;
      await expect(
        client.appendAnnotations(5001, completed.output, annotations),
      ).rejects.toMatchObject({ reason: 'response' });
      await expect(client.update(5001, completed)).rejects.toMatchObject({ reason: 'uncertain' });
      await expect(
        client.appendAnnotations(5001, completed.output, annotations),
      ).rejects.toMatchObject({ reason: 'uncertain' });
      expect(requests.slice(start).map((request) => request.method)).toEqual([
        'GET',
        ...Array(batch).fill('PATCH'),
      ]);
    },
  );

  it('sends only the validated values of computed output and annotation fields', async () => {
    const { client, requests, savedAnnotations } = await loopback();
    await client.create(create);
    await client.update(5001, inProgress);
    let titleReads = 0;
    let pathReads = 0;
    const output = {
      ...completed.output,
      get title() {
        return ++titleReads === 1 ? completed.output.title : '';
      },
    };
    const last = annotations[50]!;
    await client.appendAnnotations(5001, output, [
      ...annotations.slice(0, 50),
      {
        ...last,
        get path() {
          return ++pathReads <= 4 ? last.path : '../outside.ts';
        },
      },
    ]);
    expect(savedAnnotations).toEqual(annotations.slice(0, 51));
    const patches = requests.filter((request) => request.method === 'PATCH').slice(1);
    expect(patches).toHaveLength(2);
    for (const patch of patches) expect(patch.body).toMatchObject({ output: completed.output });
    expect(titleReads).toBe(1);
    expect(pathReads).toBe(1);
  });

  it('guards against an update started during annotation snapshotting', async () => {
    const { client, savedAnnotations } = await loopback();
    await client.create(create);
    await client.update(5001, inProgress);
    let update: Promise<unknown> | undefined;
    const annotation = annotations[0]!;
    await client.appendAnnotations(5001, completed.output, [
      {
        ...annotation,
        get message() {
          update ??= client.update(5001, completed).catch((error: unknown) => error);
          return annotation.message;
        },
      },
    ]);
    expect(await update).toMatchObject({ reason: 'busy' });
    expect(savedAnnotations).toEqual([annotation]);
  });

  it('guards against an append started during update validation', async () => {
    const { client, requests } = await loopback();
    await client.create(create);
    await client.update(5001, inProgress);
    let append: Promise<unknown> | undefined;
    const start = requests.length;
    await client.update(5001, {
      ...completed,
      output: {
        ...completed.output,
        get title() {
          append ??= client
            .appendAnnotations(5001, completed.output, annotations)
            .catch((error: unknown) => error);
          return completed.output.title;
        },
      },
    });
    expect(await append).toMatchObject({ reason: 'busy' });
    expect(requests.slice(start).map((request) => request.method)).toEqual(['PATCH']);
  });

  it('rejects the whole invalid batch before any network request', async () => {
    const { client, requests } = await loopback();
    await expect(
      client.appendAnnotations(5001, completed.output, [
        ...annotations,
        { ...annotations[0]!, start_line: 0 },
      ]),
    ).rejects.toMatchObject({ reason: 'request' });
    expect(requests).toHaveLength(0);
  });

  it('rejects non-repository paths in a later batch before any request', async () => {
    const { client, requests } = await loopback();
    for (const path of [
      '../outside.ts',
      'src/../outside.ts',
      '/absolute.ts',
      'src//file.ts',
      './file.ts',
      'src/file.ts/',
      'src\\file.ts',
      'src/\u0001file.ts',
      'src/\ud800.ts',
    ]) {
      await expect(
        client.appendAnnotations(5001, completed.output, [
          ...annotations.slice(0, 50),
          { ...annotations[0]!, path },
        ]),
      ).rejects.toMatchObject({ reason: 'request' });
    }
    expect(requests).toHaveLength(0);
    await client.create(create);
    await client.update(5001, inProgress);
    await client.appendAnnotations(5001, completed.output, [
      { ...annotations[0]!, path: 'src/é 😀.ts' },
    ]);
    expect(requests.filter((r) => r.method === 'PATCH')).toHaveLength(2);
  });

  it('lets ordinary updates queue together and holds the append guard until all settle', async () => {
    const { client, queue, requests } = await loopback();
    await client.create(create);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const blocker = queue.schedule({ installationId: '42', method: 'POST' }, async () => gate);
    const controller = new AbortController();
    const cancelled = client.update(5001, inProgress, controller.signal);
    const cancellation = expect(cancelled).rejects.toMatchObject({ reason: 'cancelled' });
    const progress = client.update(5001, inProgress);
    const completion = client.update(5001, completed);
    expect(queue.pending('42')).toBe(3);
    controller.abort();
    await cancellation;
    await expect(
      client.appendAnnotations(5001, completed.output, annotations),
    ).rejects.toMatchObject({
      reason: 'busy',
    });
    release();
    await blocker;
    await expect(progress).resolves.toMatchObject({ status: 'in_progress' });
    await expect(completion).resolves.toMatchObject({ status: 'completed' });
    expect(
      requests
        .filter((r) => r.method === 'PATCH')
        .map((r) => (r.body as { status: string }).status),
    ).toEqual(['in_progress', 'completed']);
    await expect(
      client.appendAnnotations(5001, completed.output, annotations),
    ).rejects.toMatchObject({
      reason: 'request',
    });
  });

  it('validates UTF-8 message bytes in all batches before any request', async () => {
    const { client, requests } = await loopback();
    const message = '😀'.repeat(16383) + 'abc'; // 65,535 bytes
    await expect(
      client.appendAnnotations(5001, completed.output, [
        ...annotations.slice(0, 50),
        { ...annotations[0]!, message: message + 'd' },
      ]),
    ).rejects.toMatchObject({ reason: 'request' });
    expect(requests).toHaveLength(0);
    await client.create(create);
    await client.update(5001, inProgress);
    await client.appendAnnotations(5001, completed.output, [{ ...annotations[0]!, message }]);
    expect(requests.filter((r) => r.method === 'PATCH')).toHaveLength(2);
  });

  it('guards a queued completion against a later append', async () => {
    const { client, queue, requests } = await loopback();
    await client.create(create);
    await client.update(5001, inProgress);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const blocker = queue.schedule({ installationId: '42', method: 'POST' }, async () => gate);
    const completion = client.update(5001, completed);
    expect(queue.pending('42')).toBe(1);
    await expect(
      client.appendAnnotations(5001, completed.output, annotations),
    ).rejects.toMatchObject({ reason: 'busy' });
    release();
    await blocker;
    await completion;
    expect(requests.filter((r) => r.method === 'PATCH')).toHaveLength(2);
    await expect(
      client.appendAnnotations(5001, completed.output, annotations),
    ).rejects.toMatchObject({ reason: 'request' });
  });

  it('guards a queued append against a later completion and permits cancellation before dispatch', async () => {
    const { client, queue, requests } = await loopback();
    await client.create(create);
    await client.update(5001, inProgress);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const blocker = queue.schedule({ installationId: '42', method: 'POST' }, async () => gate);
    const controller = new AbortController();
    const append = client.appendAnnotations(5001, completed.output, annotations, controller.signal);
    await vi.waitFor(() => expect(queue.pending('42')).toBe(1));
    await expect(client.update(5001, completed)).rejects.toMatchObject({ reason: 'busy' });
    controller.abort();
    await expect(append).rejects.toMatchObject({ reason: 'cancelled' });
    expect(requests.filter((r) => r.method === 'PATCH')).toHaveLength(1);
    release();
    await blocker;
    await expect(client.update(5001, completed)).resolves.toMatchObject({ status: 'completed' });
  });

  it('keeps the guard after cancellation of a queued later batch', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let blocker!: Promise<void>;
    const result = await loopback((seen) => {
      if (
        seen.method === 'PATCH' &&
        (seen.body as { output?: { annotations?: unknown[] } }).output?.annotations
      ) {
        blocker = result.queue.schedule({ installationId: '42', method: 'POST' }, async () => gate);
      }
    });
    const queue = result.queue;
    await result.client.create(create);
    await result.client.update(5001, inProgress);
    const controller = new AbortController();
    const append = result.client.appendAnnotations(
      5001,
      completed.output,
      annotations,
      controller.signal,
    );
    await vi.waitFor(() => expect(queue.pending('42')).toBe(1));
    controller.abort();
    await expect(append).rejects.toMatchObject({ reason: 'cancelled' });
    release();
    await blocker;
    await expect(result.client.update(5001, completed)).rejects.toMatchObject({
      reason: 'uncertain',
    });
    expect(result.requests.filter((r) => r.method === 'PATCH')).toHaveLength(2);
  });

  it('refuses a credential without checks write and makes no check request', async () => {
    const { client, requests } = await loopback((seen, response) => {
      if (seen.path.endsWith('/access_tokens')) {
        response.writeHead(201).end(JSON.stringify(token({ checks: 'read' })));
        return true;
      }
    });
    await expect(
      client.appendAnnotations(5001, completed.output, annotations),
    ).rejects.toMatchObject({ reason: 'response' });
    expect(requests.map((r) => r.path)).toEqual(['/app/installations/42/access_tokens']);
  });

  it('does nothing for an empty set of annotations', async () => {
    const { client, requests } = await loopback();
    await client.appendAnnotations(5001, completed.output, []);
    expect(requests).toHaveLength(0);
  });

  it('refuses a non-running check and sends no annotation patch', async () => {
    const { client, requests } = await loopback();
    await client.create(create);
    await expect(
      client.appendAnnotations(5001, completed.output, annotations),
    ).rejects.toMatchObject({ reason: 'request' });
    expect(requests.filter((r) => r.method === 'PATCH')).toHaveLength(0);
  });

  it('rejects concurrent appends and updates while a batch is in flight', async () => {
    let release!: () => void;
    let entered!: () => void;
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { client, requests } = await loopback(async (seen) => {
      if (seen.method === 'PATCH' && (seen.body as { output?: unknown }).output) {
        entered();
        await gate;
      }
    });
    await client.create(create);
    await client.update(5001, inProgress);
    const pending = client.appendAnnotations(5001, completed.output, annotations.slice(0, 1));
    await waiting;
    const count = requests.length;
    await expect(
      client.appendAnnotations(5001, completed.output, annotations),
    ).rejects.toMatchObject({ reason: 'busy' });
    await expect(client.update(5001, completed)).rejects.toMatchObject({ reason: 'busy' });
    expect(requests).toHaveLength(count);
    release();
    await pending;
  });

  it.each([400, 401, 403, 404, 422, 429])(
    'allows completion after the first annotation batch is rejected with HTTP %i',
    async (status) => {
      let mints = 0;
      const { client, requests } = await loopback((seen, response) => {
        if (seen.path.endsWith('/access_tokens')) {
          response
            .writeHead(201)
            .end(JSON.stringify({ ...token(), token: `synthetic-installation-token-${++mints}` }));
          return true;
        }
        if (
          seen.method === 'PATCH' &&
          (seen.body as { output?: { annotations?: unknown[] } }).output?.annotations
        ) {
          response.writeHead(status).end('{}');
          return true;
        }
      });
      await client.create(create);
      await client.update(5001, inProgress);
      const start = requests.length;

      await expect(
        client.appendAnnotations(5001, completed.output, annotations),
      ).rejects.toMatchObject({ reason: 'http', status });
      expect(requests.slice(start).map((request) => request.method)).toEqual(['GET', 'PATCH']);
      expect(requests.at(-1)?.authorization).toBe('Bearer synthetic-installation-token-1');

      await expect(client.update(5001, completed)).resolves.toMatchObject({ status: 'completed' });
      expect(requests.slice(start + 2).map((request) => request.method)).toEqual(
        status === 401 ? ['POST', 'PATCH'] : ['PATCH'],
      );
      expect(requests.at(-1)).toMatchObject({
        body: completed,
        authorization: `Bearer synthetic-installation-token-${status === 401 ? 2 : 1}`,
      });
    },
  );

  it.each([
    { batch: 1, status: 408, reason: 'http' },
    { batch: 1, status: 500, reason: 'http' },
    { batch: 1, status: 200, reason: 'response' },
    { batch: 2, status: 401, reason: 'http' },
    { batch: 2, status: 500, reason: 'http' },
  ])(
    'keeps the guard when batch $batch returns HTTP $status',
    async ({ batch, status, reason }) => {
      let patches = 0;
      const { client, requests } = await loopback((seen, response) => {
        if (seen.method === 'PATCH' && ++patches === batch + 1) {
          response.writeHead(status).end('{}');
          return true;
        }
      });
      await client.create(create);
      await client.update(5001, inProgress);
      await expect(
        client.appendAnnotations(5001, completed.output, annotations),
      ).rejects.toMatchObject({ reason });
      expect(patches).toBe(batch + 1);
      const count = requests.length;
      await expect(
        client.appendAnnotations(5001, completed.output, annotations),
      ).rejects.toMatchObject({ reason: 'uncertain' });
      await expect(client.update(5001, completed)).rejects.toMatchObject({ reason: 'uncertain' });
      expect(requests).toHaveLength(count);
    },
  );
});
