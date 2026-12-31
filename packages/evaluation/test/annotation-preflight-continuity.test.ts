import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCheckRunClient, type CheckRunClient } from '@ctr/github-app';
import { AGGREGATE_CHECK_NAME, createAggregateCheckLifecycle } from '@ctr/review';

const head = 'b'.repeat(40);
const runId = 'annotation-preflight';
const detailsUrl = `https://app.example.test/dashboard/runs/${runId}`;
const initialCount = 7;
const differingField = ['id', 'head_sha', 'name', 'external_id', 'details_url', 'status'] as const;
type Field = (typeof differingField)[number];

let directory: string;
let requests: { method: string; path: string; body?: Record<string, unknown> }[];
let check: Record<string, unknown>;
let initialReads: number;
let drift: Field | undefined;
let annotationCount: number;
let client: CheckRunClient;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ctr-annotation-preflight-'));
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  });
  const keyPath = join(directory, 'synthetic.pem');
  await writeFile(keyPath, key, { mode: 0o600 });
  vi.stubEnv('CTR_REVIEW_APP_CLIENT_ID', 'synthetic.review.app');
  vi.stubEnv('CTR_REVIEW_APP_PRIVATE_KEY_PATH', keyPath);
  requests = [];
  initialReads = 0;
  drift = undefined;
  annotationCount = initialCount;
  check = {
    id: 5002,
    name: AGGREGATE_CHECK_NAME,
    head_sha: head,
    external_id: `run:${runId}`,
    details_url: detailsUrl,
    status: 'in_progress',
    conclusion: null,
    output: { annotations_count: initialCount },
    app: { id: 900 },
  };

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
    if (url.pathname === '/repos/owner/repo/check-runs/5002' && method === 'GET') {
      initialReads++;
      const value = { ...check };
      if (drift && initialReads === 2) {
        const changed: Record<Field, unknown> = {
          id: 5999,
          head_sha: 'c'.repeat(40),
          name: 'Other check',
          external_id: 'run:other',
          details_url: 'https://app.example.test/dashboard/runs/other',
          status: 'completed',
        };
        value[drift] = changed[drift];
      }
      return Response.json(value);
    }
    if (url.pathname === '/repos/owner/repo/check-runs/5002' && method === 'PATCH') {
      const output = body?.output as { annotations?: unknown[] } | undefined;
      if (output?.annotations) {
        annotationCount += output.annotations.length;
        check = { ...check, output: { ...output, annotations_count: annotationCount } };
      } else {
        check = { ...check, ...body };
      }
      return Response.json(check);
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

function lifecycle() {
  return createAggregateCheckLifecycle(client, {
    runId,
    headSha: head,
    dashboardOrigin: 'https://app.example.test',
    existing: { id: 5002, status: 'in_progress' },
    now: () => new Date('2026-12-30T12:00:00.000Z'),
  });
}

const annotations = Array.from({ length: 101 }, (_, index) => ({
  path: 'src/example.ts',
  start_line: index + 1,
  end_line: index + 1,
  annotation_level: 'warning' as const,
  message: `Finding ${index + 1}`,
}));
const payload = {
  runId,
  check: {
    name: AGGREGATE_CHECK_NAME,
    head_sha: head,
    status: 'completed' as const,
    conclusion: 'success' as const,
    output: { title: 'Review complete', summary: 'Review summary', text: 'Review text' },
  },
};

describe('aggregate annotation preflight continuity', () => {
  it.each(differingField)(
    'refuses the first append when the client GET changes %s',
    async (field) => {
      drift = field;
      const aggregate = lifecycle();
      await expect(aggregate.complete({ ...payload, annotations })).rejects.toThrow();
      expect(requests.filter((request) => request.method === 'PATCH')).toHaveLength(0);
      expect(aggregate.status).toBe('update_uncertain');
    },
  );

  it('retains per-batch count checks for stable reads with a nonzero initial count', async () => {
    const aggregate = lifecycle();
    await aggregate.complete({ ...payload, annotations });
    const annotationWrites = requests.filter((request) => {
      const output = request.body?.output as { annotations?: unknown[] } | undefined;
      return request.method === 'PATCH' && output?.annotations !== undefined;
    });
    expect(
      annotationWrites.map(
        (request) => (request.body!.output as { annotations: unknown[] }).annotations.length,
      ),
    ).toEqual([50, 50, 1]);
    expect(annotationCount).toBe(initialCount + 101);
    expect(
      requests.filter(
        (request) => request.method === 'PATCH' && request.body?.status === 'completed',
      ),
    ).toHaveLength(1);
  });
});
