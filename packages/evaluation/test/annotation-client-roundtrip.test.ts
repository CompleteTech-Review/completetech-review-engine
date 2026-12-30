import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCheckRunClient, type CheckRunClient } from '@ctr/github-app';
import { AGGREGATE_CHECK_NAME, createAggregateCheckLifecycle } from '@ctr/review';

const head = 'a'.repeat(40);
const runId = 'annotation-roundtrip';
const detailsUrl = `https://app.example.test/dashboard/runs/${runId}`;
type RequestRecord = { method: string; path: string; body?: Record<string, unknown> };

let directory: string;
let requests: RequestRecord[];
let accepted: unknown[];
let check: Record<string, unknown> | undefined;
let client: CheckRunClient;
let failAfterSecondAppendAcceptance: boolean;
let failAfterTerminalAcceptance: boolean;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ctr-annotation-roundtrip-'));
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  });
  const keyPath = join(directory, 'synthetic.pem');
  await writeFile(keyPath, key, { mode: 0o600 });
  vi.stubEnv('CTR_REVIEW_APP_CLIENT_ID', 'synthetic.review.app');
  vi.stubEnv('CTR_REVIEW_APP_PRIVATE_KEY_PATH', keyPath);
  requests = [];
  accepted = [];
  check = undefined;
  failAfterSecondAppendAcceptance = false;
  failAfterTerminalAcceptance = false;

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
      const output = body?.output as { annotations?: unknown[] } | undefined;
      if (output?.annotations) {
        accepted.push(...output.annotations);
        check = {
          ...check,
          output: { ...output, annotations_count: accepted.length },
        };
        if (failAfterSecondAppendAcceptance && accepted.length === 100) {
          // Model a lost response after the server accepted batch two.
          throw new Error('simulated connection loss after acceptance');
        }
      } else {
        check = { ...check, ...body };
        if (failAfterTerminalAcceptance && body?.status === 'completed') {
          // Model a lost response after the terminal update was persisted.
          throw new Error('simulated connection loss after terminal acceptance');
        }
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
        summary: '界🙂'.repeat(40_000),
        text: 'Completed controlled annotation delivery.',
      },
    },
  };
}

const annotations = Array.from({ length: 101 }, (_, index) => ({
  path: 'src/example.ts',
  start_line: index + 1,
  end_line: index + 1,
  annotation_level: 'warning' as const,
  message: `Finding ${index + 1} — 修正してください 🙂`,
}));

function lifecycle() {
  return createAggregateCheckLifecycle(client, {
    runId,
    headSha: head,
    dashboardOrigin: 'https://app.example.test',
    now: () => new Date('2026-12-30T12:00:00.000Z'),
  });
}

describe('evaluation aggregate annotations through the GitHub App client', () => {
  it('delivers every annotation once in ordered 50/50/1 batches and finishes once', async () => {
    const aggregate = lifecycle();
    await aggregate.queue();
    await aggregate.start();
    const result = await aggregate.complete({ ...payload(), annotations });

    const annotationWrites = requests.filter(
      (request) =>
        request.method === 'PATCH' &&
        request.body?.output &&
        'annotations' in (request.body.output as Record<string, unknown>),
    );
    const batches = annotationWrites.map(
      (request) => (request.body!.output as { annotations: unknown[] }).annotations,
    );
    const terminalWrites = requests.filter(
      (request) => request.method === 'PATCH' && request.body?.status === 'completed',
    );
    const terminalOutput = terminalWrites[0]!.body!.output as {
      summary: string;
      text: string;
    };

    expect(result).toMatchObject({
      id: 5001,
      status: 'completed',
      conclusion: 'success',
      detailsUrl,
    });
    expect(annotationWrites.map((request) => request.path)).toEqual([
      '/repos/owner/repo/check-runs/5001',
      '/repos/owner/repo/check-runs/5001',
      '/repos/owner/repo/check-runs/5001',
    ]);
    expect(batches.map((batch) => batch.length)).toEqual([50, 50, 1]);
    expect(batches.flat()).toEqual(annotations);
    expect(accepted).toEqual(annotations);
    expect(terminalWrites).toHaveLength(1);
    expect(terminalWrites[0]!.path).toBe('/repos/owner/repo/check-runs/5001');
    expect([...terminalOutput.summary].length).toBeLessThanOrEqual(65_535);
    expect(terminalOutput.summary).toContain('truncated');
    expect(terminalOutput.text).toBe('Completed controlled annotation delivery.');
  }, 30_000);

  it('does not retry a prefix accepted before the second append response was lost', async () => {
    const aggregate = lifecycle();
    await aggregate.queue();
    await aggregate.start();
    failAfterSecondAppendAcceptance = true;

    await expect(aggregate.complete({ ...payload(), annotations })).rejects.toThrow();
    expect(accepted).toEqual(annotations.slice(0, 100));
    expect(aggregate.status).toBe('update_uncertain');
    const requestCountAfterFailure = requests.length;
    await expect(aggregate.complete({ ...payload(), annotations })).rejects.toThrow(
      'check run update requires reconciliation',
    );
    expect(requests).toHaveLength(requestCountAfterFailure);
    expect(accepted).toEqual(annotations.slice(0, 100));
    expect(
      requests.filter(
        (request) => request.method === 'PATCH' && request.body?.status === 'completed',
      ),
    ).toHaveLength(0);
  }, 30_000);

  it('reads back an accepted terminal update after restart and restores its terminal lifecycle', async () => {
    const aggregate = lifecycle();
    await aggregate.queue();
    await aggregate.start();
    failAfterTerminalAcceptance = true;

    await expect(aggregate.complete({ ...payload(), annotations })).rejects.toThrow(
      'Check run request failed: transport',
    );
    expect(aggregate.status).toBe('update_uncertain');
    expect(accepted).toEqual(annotations);

    const stored = await client.get(5001);
    expect(stored).toMatchObject({
      id: 5001,
      name: AGGREGATE_CHECK_NAME,
      headSha: head,
      externalId: `run:${runId}`,
      status: 'completed',
      conclusion: 'success',
      detailsUrl,
    });

    const restored = createAggregateCheckLifecycle(client, {
      runId,
      headSha: head,
      dashboardOrigin: 'https://app.example.test',
      existing: { id: stored.id, status: stored.status },
    });
    expect(restored.status).toBe('completed');
    const requestCountAfterReadback = requests.length;
    await expect(restored.complete({ ...payload(), annotations })).rejects.toThrow(
      'check run cannot move from completed to completed',
    );
    expect(requests).toHaveLength(requestCountAfterReadback);
    expect(
      requests.filter((request) => request.method === 'POST' && request.body?.name),
    ).toHaveLength(1);
    expect(
      requests.filter(
        (request) =>
          request.method === 'PATCH' &&
          request.body?.output &&
          'annotations' in (request.body.output as Record<string, unknown>),
      ),
    ).toHaveLength(3);
    expect(
      requests.filter(
        (request) => request.method === 'PATCH' && request.body?.status === 'completed',
      ),
    ).toHaveLength(1);
  }, 30_000);

  it('blocks a stale in-progress restart when preflight reads the completed check', async () => {
    const aggregate = lifecycle();
    await aggregate.queue();
    await aggregate.start();
    check = {
      ...check,
      status: 'completed',
      conclusion: 'success',
      completed_at: '2026-12-30T12:00:00.000Z',
    };
    const stale = createAggregateCheckLifecycle(client, {
      runId,
      headSha: head,
      dashboardOrigin: 'https://app.example.test',
      existing: { id: 5001, status: 'in_progress' },
    });

    await expect(stale.complete(payload())).rejects.toThrow(
      'check run response does not match in_progress',
    );
    expect(stale.status).toBe('in_progress');
    expect(requests.at(-1)).toMatchObject({
      method: 'GET',
      path: '/repos/owner/repo/check-runs/5001',
    });
    expect(
      requests.filter(
        (request) => request.method === 'PATCH' && request.body?.status === 'completed',
      ),
    ).toHaveLength(0);
    expect(accepted).toHaveLength(0);
    expect(
      requests.filter((request) => request.method === 'POST' && request.body?.name),
    ).toHaveLength(1);
  }, 30_000);
});
