import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCheckRunClient, type CheckRunClient } from '@ctr/github-app';
import { AGGREGATE_CHECK_NAME, createAggregateCheckLifecycle } from '@ctr/review';

const head = 'b'.repeat(40);
const runId = 'annotation-text-boundaries';
const terminalStatus = 'completed';
type RequestRecord = { method: string; path: string; body?: Record<string, unknown> };

let directory: string;
let requests: RequestRecord[];
let accepted: unknown[];
let check: Record<string, unknown> | undefined;
let client: CheckRunClient;
let loseTerminalResponse: boolean;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ctr-annotation-text-boundaries-'));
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
  loseTerminalResponse = false;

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
      return Response.json(check);
    }
    if (url.pathname === '/repos/owner/repo/check-runs/5001' && method === 'PATCH') {
      const output = body?.output as { annotations?: unknown[] } | undefined;
      if (output?.annotations) {
        accepted.push(...output.annotations);
        check = { ...check, output: { ...output, annotations_count: accepted.length } };
      } else {
        check = { ...check, ...body };
        if (loseTerminalResponse && body?.status === terminalStatus) {
          throw new Error('simulated connection loss after completion acceptance');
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

function annotations(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    path: `src/example-${index + 1}.ts`,
    start_line: index + 1,
    end_line: index + 1,
    annotation_level: (index % 2 === 0 ? 'warning' : 'notice') as 'warning' | 'notice',
    message: `Finding ${index + 1}: 修正🙂 e\u0301`,
  }));
}

function lifecycle() {
  return createAggregateCheckLifecycle(client, {
    runId,
    headSha: head,
    dashboardOrigin: 'https://app.example.test',
    now: () => new Date('2026-12-30T12:00:00.000Z'),
  });
}

function payload(summary: string, items: ReturnType<typeof annotations>) {
  return {
    runId,
    check: {
      name: AGGREGATE_CHECK_NAME,
      head_sha: head,
      status: 'completed' as const,
      conclusion: 'success' as const,
      output: { title: 'Review complete', summary, text: 'Boundary matrix completed.' },
    },
    annotations: items,
  };
}

const exactSummary = `${'界'.repeat(65_534)}🙂`;
const overLimitSummary = `${'界'.repeat(65_518)}e\u0301🙂${'Z'.repeat(20)}`;

async function start() {
  const aggregate = lifecycle();
  await aggregate.queue();
  await aggregate.start();
  return aggregate;
}

describe('evaluation annotation text boundaries through the GitHub App client', () => {
  it.each([49, 50, 51, 100])(
    'round trips %i distinct annotations in ordered batches with exact and over-limit Unicode summaries',
    async (count) => {
      for (const summary of [exactSummary, overLimitSummary]) {
        const aggregate = await start();
        const items = annotations(count);
        await expect(aggregate.complete(payload(summary, items))).resolves.toMatchObject({
          id: 5001,
          status: terminalStatus,
          conclusion: 'success',
        });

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
          (request) => request.method === 'PATCH' && request.body?.status === terminalStatus,
        );
        const finalSummary = (terminalWrites[0]!.body!.output as { summary: string }).summary;
        const expectedBatchSizes = Array.from({ length: Math.ceil(count / 50) }, (_, index) =>
          Math.min(50, count - index * 50),
        );

        expect(batches.map((batch) => batch.length)).toEqual(expectedBatchSizes);
        expect(batches.flat()).toEqual(items);
        expect(accepted).toEqual(items);
        expect(finalSummary).toBe(
          summary === exactSummary
            ? exactSummary
            : `${'界'.repeat(65_518)}e\u0301🙂\n… [truncated]`,
        );
        expect([...finalSummary].length).toBeLessThanOrEqual(65_535);
        expect(terminalWrites).toHaveLength(1);
        expect(terminalWrites[0]!.body!.output).toMatchObject({
          title: 'Review complete',
          text: 'Boundary matrix completed.',
        });

        client.close();
        client = createCheckRunClient({
          app: 'review',
          appId: 900,
          installationId: 42,
          repositoryId: 123,
          owner: 'owner',
          repo: 'repo',
        });
        requests = [];
        accepted = [];
        check = undefined;
      }
    },
    30_000,
  );

  it('marks a lost completion response uncertain after all appends and refuses a second append', async () => {
    const aggregate = await start();
    const items = annotations(51);
    loseTerminalResponse = true;

    await expect(aggregate.complete(payload(exactSummary, items))).rejects.toThrow();
    expect(accepted).toEqual(items);
    expect(aggregate.status).toBe('update_uncertain');
    const requestCountAfterLoss = requests.length;

    await expect(aggregate.complete(payload(exactSummary, items))).rejects.toThrow(
      'check run update requires reconciliation',
    );
    expect(requests).toHaveLength(requestCountAfterLoss);
    expect(accepted).toEqual(items);
    expect(
      requests.filter(
        (request) =>
          request.method === 'PATCH' &&
          request.body?.output &&
          'annotations' in (request.body.output as Record<string, unknown>),
      ),
    ).toHaveLength(2);
    expect(
      requests.filter(
        (request) => request.method === 'PATCH' && request.body?.status === terminalStatus,
      ),
    ).toHaveLength(1);
  }, 30_000);
});
