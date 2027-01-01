import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCheckRunClient, type CheckRunClient } from '@ctr/github-app';
import { AGGREGATE_CHECK_NAME, createAggregateCheckLifecycle } from '@ctr/review';

const head = 'b'.repeat(40);
const runId = 'annotation-cancel-boundaries';
const detailsUrl = `https://app.example.test/dashboard/runs/${runId}`;
type RequestRecord = { method: string; path: string; body?: Record<string, unknown> };

let directory: string;
let requests: RequestRecord[];
let accepted: unknown[];
let check: Record<string, unknown> | undefined;
let client: CheckRunClient;
let cancelAfterAccepted: number | undefined;
let cancelOnPreflightRead = false;
let activeController: AbortController | undefined;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ctr-annotation-cancel-'));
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
  cancelAfterAccepted = undefined;
  cancelOnPreflightRead = false;
  activeController = undefined;

  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = init?.body
      ? (JSON.parse(String(init.body)) as Record<string, unknown>)
      : undefined;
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
      if (cancelOnPreflightRead && check?.status === 'in_progress') {
        cancelOnPreflightRead = false;
        activeController?.abort();
      }
      return Response.json(check);
    }
    if (url.pathname === '/repos/owner/repo/check-runs/5001' && method === 'PATCH') {
      const output = body?.output as { annotations?: unknown[] } | undefined;
      if (output?.annotations) {
        accepted.push(...output.annotations);
        check = { ...check, output: { ...output, annotations_count: accepted.length } };
        if (accepted.length === cancelAfterAccepted) activeController?.abort();
      } else {
        check = { ...check, ...body };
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

const annotations = Array.from({ length: 101 }, (_, index) => ({
  path: 'src/example.ts',
  start_line: index + 1,
  end_line: index + 1,
  annotation_level: 'warning' as const,
  message: `Finding ${index + 1} — 修正してください 🙂`,
}));

function payload(summary = 'Summary', text = 'Details') {
  return {
    runId,
    check: {
      name: AGGREGATE_CHECK_NAME,
      head_sha: head,
      status: 'completed' as const,
      conclusion: 'success' as const,
      output: { title: 'Review complete', summary, text },
    },
  };
}

function lifecycle() {
  return createAggregateCheckLifecycle(client, {
    runId,
    headSha: head,
    dashboardOrigin: 'https://app.example.test',
    now: () => new Date('2026-12-30T12:00:00.000Z'),
  });
}

async function startedLifecycle() {
  const aggregate = lifecycle();
  await aggregate.queue();
  await aggregate.start();
  return aggregate;
}

describe('aggregate annotation cancellation through the GitHub App client', () => {
  it.each([50, 100])(
    'preserves the accepted prefix and stops after cancellation at %i annotations',
    async (acceptedCount) => {
      const aggregate = await startedLifecycle();
      const controller = new AbortController();
      activeController = controller;
      cancelAfterAccepted = acceptedCount;

      await expect(
        aggregate.complete({ ...payload(), annotations }, controller.signal),
      ).rejects.toThrow();
      expect(accepted).toEqual(annotations.slice(0, acceptedCount));
      expect(aggregate.status).toBe('update_uncertain');
      const appends = requests.filter(
        (request) =>
          request.method === 'PATCH' &&
          request.body?.output &&
          'annotations' in (request.body.output as Record<string, unknown>),
      );
      expect(
        appends.map(
          (request) => (request.body!.output as { annotations: unknown[] }).annotations.length,
        ),
      ).toEqual(acceptedCount === 50 ? [50] : [50, 50]);
      expect(
        requests.filter(
          (request) => request.method === 'PATCH' && request.body?.status === 'completed',
        ),
      ).toHaveLength(0);
      const countAfterCancel = requests.length;
      await expect(aggregate.complete({ ...payload(), annotations })).rejects.toThrow(
        'check run update requires reconciliation',
      );
      expect(requests).toHaveLength(countAfterCancel);
      expect(accepted).toHaveLength(acceptedCount);
    },
  );

  it('cancels during the preflight read without sending annotations or changing lifecycle state', async () => {
    const aggregate = await startedLifecycle();
    const controller = new AbortController();
    activeController = controller;
    cancelOnPreflightRead = true;

    await expect(
      aggregate.complete({ ...payload(), annotations }, controller.signal),
    ).rejects.toThrow();
    expect(aggregate.status).toBe('in_progress');
    expect(accepted).toEqual([]);
    expect(
      requests.filter(
        (request) =>
          request.method === 'PATCH' &&
          request.body?.output &&
          'annotations' in (request.body.output as Record<string, unknown>),
      ),
    ).toHaveLength(0);
    expect(
      requests.filter(
        (request) => request.method === 'PATCH' && request.body?.status === 'completed',
      ),
    ).toHaveLength(0);
  });

  it('bounds multibyte output exactly and preserves ordered duplicate annotations and dashboard URL', async () => {
    const aggregate = await startedLifecycle();
    const summary = '界🙂'.repeat(40_000);
    const text = 'é🧪'.repeat(40_000);
    const repeated = [...annotations.slice(0, 50), annotations[0]!];
    const result = await aggregate.complete({ ...payload(summary, text), annotations: repeated });
    const terminal = requests.find(
      (request) => request.method === 'PATCH' && request.body?.status === 'completed',
    )!;
    const output = terminal.body!.output as { summary: string; text: string };
    const batches = requests
      .filter(
        (request) =>
          request.method === 'PATCH' &&
          request.body?.output &&
          'annotations' in (request.body.output as Record<string, unknown>),
      )
      .map((request) => (request.body!.output as { annotations: unknown[] }).annotations);

    expect(result.detailsUrl).toBe(detailsUrl);
    expect(terminal.body?.details_url).toBe(detailsUrl);
    expect([...output.summary]).toHaveLength(65_535);
    expect([...output.text]).toHaveLength(65_535);
    expect(output.summary).toContain('truncated');
    expect(output.text).toContain('truncated');
    expect(batches.flat()).toEqual(repeated);
    expect(accepted).toEqual(repeated);
  }, 30_000);
});
