import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCheckRunClient, type CheckRunClient } from '@ctr/github-app';
import { AGGREGATE_CHECK_NAME, createAggregateCheckLifecycle } from '@ctr/review';

const head = 'b'.repeat(40);
const runId = 'dashboard-continuity';
const dashboardOrigin = 'https://app.example.test';
const detailsUrl = `${dashboardOrigin}/dashboard/runs/${runId}`;
const alternateDetailsUrl = `${dashboardOrigin}/dashboard/runs/other-run`;
type RequestRecord = { method: string; path: string; body?: Record<string, unknown> };

let directory: string;
let requests: RequestRecord[];
let accepted: unknown[];
let check: Record<string, unknown> | undefined;
let client: CheckRunClient;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ctr-dashboard-continuity-'));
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

  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = init?.body
      ? (JSON.parse(String(init.body)) as Record<string, unknown>)
      : undefined;
    // Record protocol data only. Authorization headers and tokens are not retained.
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
        id: 5101,
        conclusion: null,
        app: { id: 900 },
        html_url: 'https://github.com/owner/repo/runs/5101',
        output: { annotations_count: 0 },
        ...body,
      };
      return Response.json(check, { status: 201 });
    }
    if (url.pathname === '/repos/owner/repo/check-runs/5101' && method === 'GET') {
      return Response.json(check);
    }
    if (url.pathname === '/repos/owner/repo/check-runs/5101' && method === 'PATCH') {
      const output = body?.output as { annotations?: unknown[] } | undefined;
      if (output?.annotations) {
        accepted.push(...output.annotations);
        check = {
          ...check,
          details_url: body?.details_url ?? check?.details_url,
          output: { ...output, annotations_count: accepted.length },
        };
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

function lifecycle(existing?: { id: number; status: 'in_progress' }) {
  return createAggregateCheckLifecycle(client, {
    runId,
    headSha: head,
    dashboardOrigin,
    now: () => new Date('2026-12-30T12:00:00.000Z'),
    ...(existing ? { existing } : {}),
  });
}

const annotations = Array.from({ length: 57 }, (_, index) => ({
  path: 'src/review.ts',
  start_line: index + 1,
  end_line: index + 1,
  annotation_level: 'notice' as const,
  message: `Finding ${index + 1}: 修正してください 🙂`,
}));

function completion() {
  return {
    runId,
    check: {
      name: AGGREGATE_CHECK_NAME,
      head_sha: head,
      status: 'completed' as const,
      conclusion: 'failure' as const,
      output: {
        title: 'Review needs changes',
        summary: '界🙂'.repeat(40_000),
        text: 'Controlled lifecycle completed with findings.',
      },
    },
  };
}

describe('aggregate dashboard URL continuity through the check client', () => {
  it('keeps the run URL through create, restart, annotation batches and completion', async () => {
    const aggregate = lifecycle();
    const queued = await aggregate.queue();
    expect(queued).toMatchObject({ id: 5101, detailsUrl, status: 'queued' });
    const started = await aggregate.start();
    expect(started).toMatchObject({ id: 5101, detailsUrl, status: 'in_progress' });

    const stored = await client.get(5101);
    expect(stored).toMatchObject({
      id: 5101,
      name: AGGREGATE_CHECK_NAME,
      headSha: head,
      externalId: `run:${runId}`,
      status: 'in_progress',
      detailsUrl,
    });
    const restored = lifecycle({ id: stored.id, status: 'in_progress' });
    const completed = await restored.complete({ ...completion(), annotations });

    expect(completed).toMatchObject({
      id: 5101,
      name: AGGREGATE_CHECK_NAME,
      headSha: head,
      status: 'completed',
      conclusion: 'failure',
      detailsUrl,
    });
    expect(accepted).toEqual(annotations);

    const creates = requests.filter((request) => request.method === 'POST' && request.body?.name);
    const updates = requests.filter((request) => request.method === 'PATCH');
    expect(creates).toHaveLength(1);
    expect(creates[0]?.body).toMatchObject({
      name: AGGREGATE_CHECK_NAME,
      head_sha: head,
      external_id: `run:${runId}`,
      details_url: detailsUrl,
      status: 'queued',
    });
    expect(updates).toHaveLength(4);
    expect(updates[0]?.body?.details_url).toBe(detailsUrl);
    expect(updates.at(-1)?.body?.details_url).toBe(detailsUrl);
    const appendWrites = updates.filter(
      (request) => 'annotations' in ((request.body?.output ?? {}) as object),
    );
    expect(
      appendWrites.map(
        (request) => (request.body?.output as { annotations: unknown[] }).annotations.length,
      ),
    ).toEqual([50, 7]);
    // GitHub's annotation PATCH omits details_url; the server must retain it.
    expect(appendWrites.every((request) => !('details_url' in (request.body ?? {})))).toBe(true);
    expect(check?.details_url).toBe(detailsUrl);
    const terminal = updates.find((request) => request.body?.status === 'completed');
    expect(terminal?.body?.conclusion).toBe('failure');
    const terminalOutput = terminal?.body?.output as { summary: string; text: string };
    expect([...terminalOutput.summary].length).toBeLessThanOrEqual(65_535);
    expect(terminalOutput.summary).toContain('truncated');
    expect(terminalOutput.text).toBe('Controlled lifecycle completed with findings.');

    const readback = await client.get(5101);
    expect(readback).toMatchObject({
      status: 'completed',
      conclusion: 'failure',
      detailsUrl,
      name: AGGREGATE_CHECK_NAME,
      headSha: head,
    });
  }, 30_000);

  it('refuses replay when the stored URL belongs to another dashboard run', async () => {
    const aggregate = lifecycle();
    const queued = await aggregate.queue();
    await aggregate.start();
    check = { ...check, details_url: alternateDetailsUrl };
    const restored = lifecycle({ id: queued.id, status: 'in_progress' });
    const beforePreflight = requests.length;

    await expect(restored.complete(completion())).rejects.toThrow(
      'check run response does not match in_progress',
    );

    expect(restored.status).toBe('in_progress');
    expect(requests).toHaveLength(beforePreflight + 1);
    expect(requests.at(-1)).toMatchObject({
      method: 'GET',
      path: '/repos/owner/repo/check-runs/5101',
    });
    expect(requests.filter((request) => request.method === 'PATCH')).toHaveLength(1);
    expect(accepted).toHaveLength(0);
  }, 30_000);
});
