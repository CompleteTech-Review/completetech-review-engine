import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCheckRunClient } from '@ctr/github-app';
import { AGGREGATE_CHECK_NAME, createAggregateCheckLifecycle } from '@ctr/review';

// Offline proof of issue #392: the lifecycle and the real check-run client, joined by an
// in-memory `fetch`. No network, no product credential and no GitHub host is used.
const head = 'a'.repeat(40);
const runId = 'run-1';
const origin = 'https://app.example.test';
const detailsUrl = `${origin}/dashboard/runs/${runId}`;
const tokenUrl = 'https://api.github.com/app/installations/42/access_tokens';
const checksUrl = 'https://api.github.com/repos/owner/repo/check-runs';

type Sent = { method: string; url: string; body: Record<string, unknown> | undefined };

let dir: string;
let sent: Sent[];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'aggregate-check-fixture-'));
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  });
  await writeFile(join(dir, 'fixture.pem'), key);
  vi.stubEnv('CTR_REVIEW_APP_CLIENT_ID', 'synthetic');
  vi.stubEnv('CTR_REVIEW_APP_PRIVATE_KEY_PATH', join(dir, 'fixture.pem'));
  sent = [];
  let record: Record<string, unknown> | undefined;
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body
      ? (JSON.parse(String(init.body)) as Record<string, unknown>)
      : undefined;
    sent.push({ method, url, body });
    if (url === tokenUrl && method === 'POST') {
      return Response.json(
        {
          token: 'synthetic-token',
          expires_at: new Date(Date.now() + 3600000).toISOString(),
          permissions: { checks: 'write', metadata: 'read' },
          repositories: [{ id: 123 }],
        },
        { status: 201 },
      );
    }
    if (url === checksUrl && method === 'POST') {
      record = {
        id: 5001,
        head_sha: head,
        conclusion: null,
        app: { id: 900 },
        html_url: 'https://github.com/x',
        ...body,
      };
      return Response.json(record, { status: 201 });
    }
    if (url === `${checksUrl}/5001` && method === 'GET') return Response.json(record);
    if (url === `${checksUrl}/5001` && method === 'PATCH') {
      record = { ...record, ...body };
      return Response.json(record);
    }
    throw new Error(`Unexpected fixture request: ${method} ${url}`);
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

function newClient() {
  return createCheckRunClient({
    app: 'review',
    appId: 900,
    installationId: 42,
    repositoryId: 123,
    owner: 'owner',
    repo: 'repo',
  });
}

function payload(
  conclusion: 'success' | 'failure' | 'neutral' | 'action_required',
  head_sha = head,
) {
  return {
    runId,
    check: {
      name: AGGREGATE_CHECK_NAME,
      head_sha,
      status: 'completed' as const,
      conclusion,
      output: { title: 'Review', summary: 'Summary', text: 'Text' },
    },
  };
}

// The shared write queue spaces writes, so each test takes seconds in real time.
vi.setConfig({ testTimeout: 30_000 });

describe('aggregate check lifecycle through the check-run client', () => {
  it.each(['success', 'failure', 'neutral', 'action_required'] as const)(
    'moves queued, in_progress, completed(%s) with the dashboard URL on every write',
    async (conclusion) => {
      const client = newClient();
      try {
        const lifecycle = createAggregateCheckLifecycle(client, {
          runId,
          headSha: head,
          dashboardOrigin: origin,
        });
        expect((await lifecycle.queue()).status).toBe('queued');
        expect((await lifecycle.start()).status).toBe('in_progress');
        const done = await lifecycle.complete(payload(conclusion));
        expect(done).toMatchObject({ status: 'completed', conclusion, detailsUrl });
        const writes = sent.filter((r) => r.url !== tokenUrl && r.method !== 'GET');
        expect(writes.map((r) => `${r.method} ${r.url}`)).toEqual([
          `POST ${checksUrl}`,
          `PATCH ${checksUrl}/5001`,
          `PATCH ${checksUrl}/5001`,
        ]);
        expect(writes.map((r) => r.body?.status)).toEqual(['queued', 'in_progress', 'completed']);
        expect(writes.map((r) => r.body?.details_url)).toEqual([
          detailsUrl,
          detailsUrl,
          detailsUrl,
        ]);
        expect(writes[0]!.body).toMatchObject({ name: 'CompleteTech Review', head_sha: head });
        expect(writes[2]!.body?.conclusion).toBe(conclusion);
        expect(writes.slice(0, 2).every((r) => r.body?.conclusion === undefined)).toBe(true);
      } finally {
        client.close();
      }
    },
  );

  it('sends nothing for a refused step', async () => {
    const client = newClient();
    try {
      const lifecycle = createAggregateCheckLifecycle(client, {
        runId,
        headSha: head,
        dashboardOrigin: origin,
      });
      await expect(lifecycle.start()).rejects.toMatchObject({ reason: 'transition' });
      expect(sent).toEqual([]);
      await expect(lifecycle.complete(payload('success'))).rejects.toMatchObject({
        reason: 'transition',
      });
      expect(sent).toEqual([]);
      await lifecycle.queue();
      const before = sent.length;
      await expect(lifecycle.queue()).rejects.toMatchObject({ reason: 'transition' });
      expect(sent).toHaveLength(before);
      await expect(lifecycle.complete(payload('success'))).rejects.toMatchObject({
        reason: 'transition',
      });
      expect(sent).toHaveLength(before);
      await expect(lifecycle.complete(payload('success', 'b'.repeat(40)))).rejects.toMatchObject({
        reason: 'configuration',
      });
      expect(sent).toHaveLength(before);
    } finally {
      client.close();
    }
  });

  it('keeps a completed check terminal', async () => {
    const client = newClient();
    try {
      const lifecycle = createAggregateCheckLifecycle(client, {
        runId,
        headSha: head,
        dashboardOrigin: origin,
      });
      await lifecycle.queue();
      await lifecycle.start();
      await lifecycle.complete(payload('success'));
      const before = sent.length;
      await expect(lifecycle.complete(payload('failure'))).rejects.toMatchObject({
        reason: 'transition',
      });
      expect(sent).toHaveLength(before);
    } finally {
      client.close();
    }
  });

  it.each([
    ['an http origin', 'http://app.example.test'],
    ['an origin with a path', 'https://app.example.test/x'],
    ['an origin with credentials', 'https://user:pw@app.example.test'],
  ])('refuses %s before any request is made', (_label, bad) => {
    const client = newClient();
    try {
      expect(() =>
        createAggregateCheckLifecycle(client, { runId, headSha: head, dashboardOrigin: bad }),
      ).toThrowError(expect.objectContaining({ reason: 'configuration' }));
      expect(sent).toEqual([]);
    } finally {
      client.close();
    }
  });
});
