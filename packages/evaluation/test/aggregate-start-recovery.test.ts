import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCheckRunClient, type CheckRunClient } from '@ctr/github-app';
import { AGGREGATE_CHECK_NAME, createAggregateCheckLifecycle } from '@ctr/review';

const head = 'a'.repeat(40);
const alteredHead = 'b'.repeat(40);
const runId = 'aggregate-start-recovery';
const detailsUrl = `https://app.example.test/dashboard/runs/${runId}`;
type RequestRecord = { method: string; path: string; body?: Record<string, unknown> };

let directory: string;
let requests: RequestRecord[];
let check: Record<string, unknown> | undefined;
let client: CheckRunClient;
let failAfterStartAcceptance: boolean;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ctr-aggregate-start-recovery-'));
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  });
  const keyPath = join(directory, 'synthetic.pem');
  await writeFile(keyPath, key, { mode: 0o600 });
  vi.stubEnv('CTR_REVIEW_APP_CLIENT_ID', 'synthetic.review.app');
  vi.stubEnv('CTR_REVIEW_APP_PRIVATE_KEY_PATH', keyPath);
  requests = [];
  check = undefined;
  failAfterStartAcceptance = false;

  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = init?.body
      ? (JSON.parse(String(init.body)) as Record<string, unknown>)
      : undefined;
    // Retain only route and payload data; authorization headers are never recorded.
    requests.push({ method, path: `${url.pathname}${url.search}`, ...(body ? { body } : {}) });
    if (url.pathname === '/app/installations/42/access_tokens' && method === 'POST') {
      return Response.json(
        {
          token: 'synthetic-installation-token',
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          permissions: { checks: 'write', metadata: 'read' },
          repositories: [{ id: 123 }],
        },
        { status: 201 },
      );
    }
    if (url.pathname === '/repos/owner/repo/check-runs' && method === 'POST') {
      check = {
        id: 5001,
        conclusion: null,
        app: { id: 900 },
        html_url: 'https://github.com/owner/repo/runs/5001',
        output: { annotations_count: 0 },
        ...body,
      };
      return Response.json(check, { status: 201 });
    }
    if (url.pathname === '/repos/owner/repo/check-runs/5001' && method === 'GET') {
      return Response.json(check);
    }
    if (url.pathname === '/repos/owner/repo/check-runs/5001' && method === 'PATCH') {
      check = { ...check, ...body };
      if (failAfterStartAcceptance && body?.status === 'in_progress') {
        // Model a lost response after the server accepted the queued -> in_progress transition.
        throw new Error('simulated connection loss after start acceptance');
      }
      return Response.json({ ...check, app: { id: 900 } });
    }
    throw new Error(`Unexpected controlled request: ${method} ${url.pathname}`);
  };

  vi.stubGlobal('fetch', transport);
  client = createCheckRunClient({
    app: 'review',
    appId: 900,
    installationId: 42,
    repositoryId: 123,
    owner: 'owner',
    repo: 'repo',
  });
});

afterEach(async () => {
  client?.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

function lifecycle(existing?: { id: number; status: 'queued' | 'in_progress' | 'completed' }) {
  return createAggregateCheckLifecycle(client, {
    runId,
    headSha: head,
    dashboardOrigin: 'https://app.example.test',
    ...(existing ? { existing } : {}),
    now: () => new Date('2026-12-30T12:00:00.000Z'),
  });
}

function payload() {
  return {
    runId,
    check: {
      name: AGGREGATE_CHECK_NAME,
      head_sha: head,
      status: 'completed' as const,
      conclusion: 'success' as const,
      output: {
        title: 'Review complete',
        summary: 'Completed after recovering an ambiguous start response.',
        text: 'Controlled start-recovery check run.',
      },
    },
  };
}

function counts() {
  return {
    tokenPosts: requests.filter(
      (request) =>
        request.method === 'POST' && request.path === '/app/installations/42/access_tokens',
    ).length,
    creates: requests.filter(
      (request) => request.method === 'POST' && request.path === '/repos/owner/repo/check-runs',
    ).length,
    reads: requests.filter(
      (request) => request.method === 'GET' && request.path === '/repos/owner/repo/check-runs/5001',
    ).length,
    starts: requests.filter(
      (request) =>
        request.method === 'PATCH' &&
        request.path === '/repos/owner/repo/check-runs/5001' &&
        request.body?.status === 'in_progress',
    ).length,
    completions: requests.filter(
      (request) =>
        request.method === 'PATCH' &&
        request.path === '/repos/owner/repo/check-runs/5001' &&
        request.body?.status === 'completed',
    ).length,
  };
}

describe('evaluation aggregate start recovery through the GitHub App client', () => {
  it('blocks blind retry after lost start response, reads back, resumes, and completes once', async () => {
    const original = lifecycle();
    await original.queue();
    failAfterStartAcceptance = true;

    await expect(original.start()).rejects.toThrow('Check run request failed: transport');
    expect(original.status).toBe('update_uncertain');

    const countAfterLostStart = requests.length;
    await expect(original.start()).rejects.toThrow('check run update requires reconciliation');
    await expect(original.complete(payload())).rejects.toThrow(
      'check run update requires reconciliation',
    );
    expect(requests).toHaveLength(countAfterLostStart);
    expect(counts()).toEqual({
      tokenPosts: 1,
      creates: 1,
      reads: 1,
      starts: 1,
      completions: 0,
    });

    // Simulate a restart reading the known check back before resuming.
    const stored = await client.get(5001);
    expect(stored).toMatchObject({
      id: 5001,
      name: AGGREGATE_CHECK_NAME,
      headSha: head,
      externalId: `run:${runId}`,
      detailsUrl,
      status: 'in_progress',
      conclusion: null,
    });

    const resumed = lifecycle({ id: stored.id, status: stored.status });
    expect(resumed.status).toBe('in_progress');
    expect(resumed.checkRunId).toBe(5001);

    const completed = await resumed.complete(payload());
    expect(completed).toMatchObject({
      id: 5001,
      name: AGGREGATE_CHECK_NAME,
      headSha: head,
      externalId: `run:${runId}`,
      detailsUrl,
      status: 'completed',
      conclusion: 'success',
    });
    expect(resumed.status).toBe('completed');
    expect(counts()).toEqual({
      tokenPosts: 1,
      creates: 1,
      reads: 3,
      starts: 1,
      completions: 1,
    });

    const countAfterCompletion = requests.length;
    await expect(resumed.complete(payload())).rejects.toThrow(
      'check run cannot move from completed to completed',
    );
    expect(requests).toHaveLength(countAfterCompletion);
  }, 30_000);

  it('refuses terminal update when the remote head changes before completion', async () => {
    const original = lifecycle();
    await original.queue();
    failAfterStartAcceptance = true;

    await expect(original.start()).rejects.toThrow('Check run request failed: transport');
    const stored = await client.get(5001);
    expect(stored.status).toBe('in_progress');

    const resumed = lifecycle({ id: stored.id, status: stored.status });
    check = { ...check, head_sha: alteredHead };

    await expect(resumed.complete(payload())).rejects.toThrow(
      'check run response does not match in_progress',
    );
    expect(resumed.status).toBe('in_progress');
    expect(counts()).toEqual({
      tokenPosts: 1,
      creates: 1,
      reads: 3,
      starts: 1,
      completions: 0,
    });
  }, 30_000);

  it('refuses terminal update when the remote external ID changes before completion', async () => {
    const original = lifecycle();
    await original.queue();
    failAfterStartAcceptance = true;

    await expect(original.start()).rejects.toThrow('Check run request failed: transport');
    const stored = await client.get(5001);
    expect(stored.status).toBe('in_progress');

    const resumed = lifecycle({ id: stored.id, status: stored.status });
    check = { ...check, external_id: `run:${runId}-other` };

    await expect(resumed.complete(payload())).rejects.toThrow(
      'check run response does not match in_progress',
    );
    expect(resumed.status).toBe('in_progress');
    expect(counts()).toEqual({
      tokenPosts: 1,
      creates: 1,
      reads: 3,
      starts: 1,
      completions: 0,
    });
  }, 30_000);
});
