import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCheckRunClient, type CheckRunClient } from '@ctr/github-app';
import { AGGREGATE_CHECK_NAME, createAggregateCheckLifecycle } from '@ctr/review';

const head = 'a'.repeat(40);
const runId = 'aggregate-overlapping-transitions';
const detailsUrl = `https://app.example.test/dashboard/runs/${runId}`;

type RequestRecord = { method: string; path: string; body?: Record<string, unknown> };

type Deferred<T = void> = {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
};

type Gate = {
  entered: Deferred<void>;
  release: Deferred<void>;
};

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const annotations = Array.from({ length: 51 }, (_, index) => ({
  path: 'src/example.ts',
  start_line: index + 1,
  end_line: index + 1,
  annotation_level: 'warning' as const,
  message: `Synthetic finding ${index + 1}`,
}));

let directory: string;
let requests: RequestRecord[];
let accepted: unknown[];
let check: Record<string, unknown> | undefined;
let client: CheckRunClient;
let activeGates: Gate[];
let createGateHandle: Gate | undefined;
let startReadGateHandle: Gate | undefined;
let finalAppendGateHandle: Gate | undefined;
let failNextRead: boolean;
let failAfterTerminalAcceptance: boolean;

function createGate(): Gate {
  const gate = { entered: createDeferred(), release: createDeferred() };
  activeGates.push(gate);
  return gate;
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ctr-aggregate-overlapping-'));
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
  activeGates = [];
  createGateHandle = undefined;
  startReadGateHandle = undefined;
  finalAppendGateHandle = undefined;
  failNextRead = false;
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
      if (createGateHandle) {
        const gate = createGateHandle;
        createGateHandle = undefined;
        gate.entered.resolve();
        await gate.release.promise;
      }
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
      if (failNextRead) {
        failNextRead = false;
        return Response.json({ message: 'temporary read failure' }, { status: 503 });
      }
      if (startReadGateHandle && check?.status === 'queued') {
        const gate = startReadGateHandle;
        startReadGateHandle = undefined;
        gate.entered.resolve();
        await gate.release.promise;
      }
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
        if (finalAppendGateHandle && accepted.length === annotations.length) {
          const gate = finalAppendGateHandle;
          finalAppendGateHandle = undefined;
          gate.entered.resolve();
          await gate.release.promise;
        }
        return Response.json({ ...check, app: { id: 900 } });
      }
      check = { ...check, ...body };
      if (failAfterTerminalAcceptance && body?.status === 'completed') {
        // Model a lost response after the server accepted the terminal transition.
        throw new Error('simulated connection loss after terminal acceptance');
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
  for (const gate of activeGates) {
    gate.release.resolve();
  }
  activeGates = [];
  createGateHandle = undefined;
  startReadGateHandle = undefined;
  finalAppendGateHandle = undefined;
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
        summary: 'Completed under controlled overlapping transition tests.',
        text: 'Synthetic aggregate lifecycle verification.',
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
    annotationBatches: requests.filter(
      (request) =>
        request.method === 'PATCH' &&
        request.path === '/repos/owner/repo/check-runs/5001' &&
        request.body?.output &&
        'annotations' in (request.body.output as Record<string, unknown>),
    ).length,
    completions: requests.filter(
      (request) =>
        request.method === 'PATCH' &&
        request.path === '/repos/owner/repo/check-runs/5001' &&
        request.body?.status === 'completed',
    ).length,
  };
}

describe('evaluation aggregate overlapping transitions through the GitHub App client', () => {
  it('blocks competing calls while queued create is held and completes once after release', async () => {
    const aggregate = lifecycle();
    createGateHandle = createGate();
    const createGateRef = createGateHandle;

    const queueing = aggregate.queue();
    await createGateRef.entered.promise;

    await expect(aggregate.queue()).rejects.toThrow('a check run step is in flight');
    await expect(aggregate.start()).rejects.toThrow('a check run step is in flight');
    await expect(aggregate.complete(payload())).rejects.toThrow('a check run step is in flight');
    expect(counts()).toEqual({
      tokenPosts: 1,
      creates: 1,
      reads: 0,
      starts: 0,
      annotationBatches: 0,
      completions: 0,
    });

    createGateRef.release.resolve();
    const queued = await queueing;
    expect(queued).toMatchObject({
      id: 5001,
      name: AGGREGATE_CHECK_NAME,
      headSha: head,
      externalId: `run:${runId}`,
      detailsUrl,
      status: 'queued',
      conclusion: null,
    });

    const started = await aggregate.start();
    expect(started).toMatchObject({
      id: 5001,
      name: AGGREGATE_CHECK_NAME,
      headSha: head,
      externalId: `run:${runId}`,
      detailsUrl,
      status: 'in_progress',
      conclusion: null,
    });

    const completed = await aggregate.complete(payload());
    expect(completed).toMatchObject({
      id: 5001,
      name: AGGREGATE_CHECK_NAME,
      headSha: head,
      externalId: `run:${runId}`,
      detailsUrl,
      status: 'completed',
      conclusion: 'success',
    });
    expect(counts()).toEqual({
      tokenPosts: 1,
      creates: 1,
      reads: 2,
      starts: 1,
      annotationBatches: 0,
      completions: 1,
    });
  }, 30_000);

  it('blocks competing calls while start readback is held and cannot finish early', async () => {
    const aggregate = lifecycle();
    await aggregate.queue();

    startReadGateHandle = createGate();
    const startReadGateRef = startReadGateHandle;

    const starting = aggregate.start();
    await startReadGateRef.entered.promise;

    await expect(aggregate.queue()).rejects.toThrow('a check run step is in flight');
    await expect(aggregate.start()).rejects.toThrow('a check run step is in flight');
    await expect(aggregate.complete(payload())).rejects.toThrow('a check run step is in flight');
    expect(counts()).toEqual({
      tokenPosts: 1,
      creates: 1,
      reads: 1,
      starts: 0,
      annotationBatches: 0,
      completions: 0,
    });

    startReadGateRef.release.resolve();
    const started = await starting;
    expect(started).toMatchObject({
      id: 5001,
      name: AGGREGATE_CHECK_NAME,
      headSha: head,
      externalId: `run:${runId}`,
      detailsUrl,
      status: 'in_progress',
      conclusion: null,
    });

    const completed = await aggregate.complete(payload());
    expect(completed).toMatchObject({
      id: 5001,
      name: AGGREGATE_CHECK_NAME,
      headSha: head,
      externalId: `run:${runId}`,
      detailsUrl,
      status: 'completed',
      conclusion: 'success',
    });
    expect(counts()).toEqual({
      tokenPosts: 1,
      creates: 1,
      reads: 2,
      starts: 1,
      annotationBatches: 0,
      completions: 1,
    });
  }, 30_000);

  it('blocks competing calls while the final annotation append is held without duplicating a batch', async () => {
    const aggregate = lifecycle();
    await aggregate.queue();
    await aggregate.start();

    finalAppendGateHandle = createGate();
    const finalAppendGateRef = finalAppendGateHandle;

    const completing = aggregate.complete({ ...payload(), annotations });
    await finalAppendGateRef.entered.promise;

    await expect(aggregate.start()).rejects.toThrow('a check run step is in flight');
    await expect(aggregate.complete(payload())).rejects.toThrow('a check run step is in flight');
    await expect(aggregate.complete({ ...payload(), annotations })).rejects.toThrow(
      'a check run step is in flight',
    );
    expect(counts()).toEqual({
      tokenPosts: 1,
      creates: 1,
      reads: 3,
      starts: 1,
      annotationBatches: 2,
      completions: 0,
    });

    finalAppendGateRef.release.resolve();
    const completed = await completing;
    expect(completed).toMatchObject({
      id: 5001,
      name: AGGREGATE_CHECK_NAME,
      headSha: head,
      externalId: `run:${runId}`,
      detailsUrl,
      status: 'completed',
      conclusion: 'success',
    });
    expect(accepted).toEqual(annotations);
    expect(counts()).toEqual({
      tokenPosts: 1,
      creates: 1,
      reads: 3,
      starts: 1,
      annotationBatches: 2,
      completions: 1,
    });
  }, 30_000);

  it('permits a fresh attempt after a failed preflight read before any mutation is sent', async () => {
    const aggregate = lifecycle();
    await aggregate.queue();
    failNextRead = true;

    await expect(aggregate.start()).rejects.toThrow('Check run request failed: http');
    expect(aggregate.status).toBe('queued');
    expect(counts()).toEqual({
      tokenPosts: 1,
      creates: 1,
      reads: 1,
      starts: 0,
      annotationBatches: 0,
      completions: 0,
    });

    const started = await aggregate.start();
    expect(started).toMatchObject({
      id: 5001,
      name: AGGREGATE_CHECK_NAME,
      headSha: head,
      externalId: `run:${runId}`,
      detailsUrl,
      status: 'in_progress',
      conclusion: null,
    });

    const completed = await aggregate.complete(payload());
    expect(completed).toMatchObject({
      id: 5001,
      name: AGGREGATE_CHECK_NAME,
      headSha: head,
      externalId: `run:${runId}`,
      detailsUrl,
      status: 'completed',
      conclusion: 'success',
    });
    expect(counts()).toEqual({
      tokenPosts: 1,
      creates: 1,
      reads: 3,
      starts: 1,
      annotationBatches: 0,
      completions: 1,
    });
  }, 30_000);

  it('blocks retries after an ambiguous terminal write until external reconciliation reads back', async () => {
    const aggregate = lifecycle();
    await aggregate.queue();
    await aggregate.start();
    failAfterTerminalAcceptance = true;

    await expect(aggregate.complete(payload())).rejects.toThrow(
      'Check run request failed: transport',
    );
    expect(aggregate.status).toBe('update_uncertain');

    const countAfterLostTerminal = requests.length;
    await expect(aggregate.start()).rejects.toThrow('check run update requires reconciliation');
    await expect(aggregate.complete(payload())).rejects.toThrow(
      'check run update requires reconciliation',
    );
    expect(requests).toHaveLength(countAfterLostTerminal);

    const stored = await client.get(5001);
    expect(stored).toMatchObject({
      id: 5001,
      name: AGGREGATE_CHECK_NAME,
      headSha: head,
      externalId: `run:${runId}`,
      detailsUrl,
      status: 'completed',
      conclusion: 'success',
    });

    const reconciled = lifecycle({ id: stored.id, status: stored.status });
    expect(reconciled.status).toBe('completed');
    const countAfterReconcile = requests.length;
    await expect(reconciled.complete(payload())).rejects.toThrow(
      'check run cannot move from completed to completed',
    );
    expect(requests).toHaveLength(countAfterReconcile);
    expect(counts()).toEqual({
      tokenPosts: 1,
      creates: 1,
      reads: 3,
      starts: 1,
      annotationBatches: 0,
      completions: 1,
    });
  }, 30_000);
});
