import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CheckRunError,
  createCheckRunClientInternal,
  type CheckRunCreate,
  type CheckRunOutput,
} from '../src/check-client.js';
import { createWriteQueue } from '../src/write-queue.js';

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
  dir = await mkdtemp(join(tmpdir(), 'ctr-queued-estimate-'));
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

function syntheticTransport() {
  const requests: Array<{ method: string; path: string; body: unknown }> = [];
  let saved: Record<string, unknown> = {};
  const transport: typeof fetch = (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe('https://api.github.com');
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    requests.push({ method: init?.method ?? 'GET', path: url.pathname, body });

    if (url.pathname === '/app/installations/42/access_tokens') {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            token: 'synthetic-installation-token',
            expires_at: new Date(Date.now() + 3600000).toISOString(),
            permissions: { checks: 'write', metadata: 'read' },
            repositories: [{ id: 123 }],
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    }

    if (init?.method === 'POST' && url.pathname === '/repos/owner/repo/check-runs') {
      saved = {
        ...(body as Record<string, unknown>),
        id: 5001,
        conclusion: null,
        app: { id: 900 },
      };
      return Promise.resolve(
        new Response(JSON.stringify(saved), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    }

    return Promise.resolve(new Response('{}', { status: 404 }));
  };

  const queue = createWriteQueue({
    limits: {
      minIntervalMs: 0,
      buckets: [{ capacity: 1000, refillPerMs: 1 }],
      maxQueuedPerInstallation: 1000,
    },
  });

  const client = createCheckRunClientInternal(binding, env, transport, queue);
  return { client, requests };
}

const baseCreate: CheckRunCreate = {
  name: 'CompleteTech Review',
  head_sha: head,
  status: 'queued',
  external_id: 'run:run-1',
  details_url: detailsUrl,
};

describe('queued check-run create output support', () => {
  it('preserves the wire shape when no output is supplied', async () => {
    const { client, requests } = syntheticTransport();
    try {
      await client.create(baseCreate);
      const createCall = requests.find(
        (r) => r.method === 'POST' && r.path === '/repos/owner/repo/check-runs',
      );
      expect(createCall?.body).toEqual(baseCreate);
      expect('output' in (createCall?.body as Record<string, unknown>)).toBe(false);
    } finally {
      client.close();
    }
  });

  it('sends only supported output fields when an estimate output is supplied', async () => {
    const { client, requests } = syntheticTransport();
    try {
      const output = {
        title: 'Review estimate',
        summary:
          'Estimated 20 review units for 10 changed lines (formula v1). This pull request is within the automatic review size limit.',
        text: '',
        annotations: [{ path: 'src/index.ts' }],
        images: [{ alt: 'ignored' }],
      };
      await client.create({
        ...baseCreate,
        output: output as CheckRunOutput,
      });
      const createCall = requests.find(
        (r) => r.method === 'POST' && r.path === '/repos/owner/repo/check-runs',
      );
      expect(createCall?.body).toEqual({
        ...baseCreate,
        output: {
          title: output.title,
          summary: output.summary,
          text: output.text,
        },
      });
    } finally {
      client.close();
    }
  });

  it.each([
    ['null', null],
    ['array', []],
    ['empty title', { title: '', summary: 'ok', text: '' }],
    ['oversized title', { title: 'a'.repeat(256), summary: 'ok', text: '' }],
    ['empty summary', { title: 'Review estimate', summary: '', text: '' }],
    ['oversized summary', { title: 'Review estimate', summary: 'a'.repeat(65536), text: '' }],
    ['non-string text', { title: 'Review estimate', summary: 'ok', text: 123 }],
    ['NUL in summary', { title: 'Review estimate', summary: 'bad\0summary', text: '' }],
  ])('rejects invalid queued output (%s) before sending any request', async (_label, output) => {
    const { client, requests } = syntheticTransport();
    try {
      await expect(
        client.create({ ...baseCreate, output: output as unknown as CheckRunOutput }),
      ).rejects.toMatchObject({ name: CheckRunError.name, reason: 'request' });
      expect(requests).toEqual([]);
    } finally {
      client.close();
    }
  });
});
