import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CheckRunError,
  createCheckRunClient,
  type CheckRunAnnotation,
  type CheckRunClient,
} from '@ctr/github-app';
import {
  AGGREGATE_CHECK_NAME,
  CheckRunLifecycleError,
  createAggregateCheckLifecycle,
} from '@ctr/review';

const head = 'b'.repeat(40);
const dashboardOrigin = 'https://app.example.test';
const appId = 900;
const repositoryId = 123;
const timestamp = () => new Date('2026-12-31T12:00:00.000Z');

type RequestRecord = {
  method: string;
  path: string;
  body?: Record<string, unknown>;
};

type ModeledCheck = {
  id: number;
  name: string;
  head_sha: string;
  external_id: string;
  details_url: string;
  status: 'queued' | 'in_progress' | 'completed';
  conclusion: string | null;
  app: { id: number };
  html_url: string;
  output: Record<string, unknown>;
};

type RunTranscript = {
  runId: string;
  checkId: number;
  name: string;
  headSha: string;
  externalId: string;
  detailsUrl: string;
  annotations: readonly CheckRunAnnotation[];
  acceptedPrefix: readonly CheckRunAnnotation[];
  terminalStatus: 'completed' | 'in_progress';
  terminalConclusion: 'failure' | 'success' | null;
  lifecycleStatus: 'completed' | 'update_uncertain';
};

type Barrier = {
  promise: Promise<void>;
  release: () => void;
};

function createBarrier(): Barrier {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function makeAnnotations(runTag: string, count: number): CheckRunAnnotation[] {
  return Array.from({ length: count }, (_, index) => ({
    path: `src/${runTag}.ts`,
    start_line: index + 1,
    end_line: index + 1,
    annotation_level: 'notice' as const,
    message: `${runTag} finding ${index + 1}`,
  }));
}

function makeComposedCheck(
  conclusion: 'failure' | 'success',
  title: string,
  summary: string,
  text: string,
) {
  return {
    name: AGGREGATE_CHECK_NAME,
    head_sha: head,
    status: 'completed' as const,
    conclusion,
    output: { title, summary, text },
  };
}

function makeTranscript(input: {
  runId: string;
  checkId: number;
  annotations: readonly CheckRunAnnotation[];
  acceptedCount: number;
  terminalStatus: 'completed' | 'in_progress';
  terminalConclusion: 'failure' | 'success' | null;
  lifecycleStatus: 'completed' | 'update_uncertain';
}): RunTranscript {
  return {
    runId: input.runId,
    checkId: input.checkId,
    name: AGGREGATE_CHECK_NAME,
    headSha: head,
    externalId: `run:${input.runId}`,
    detailsUrl: `${dashboardOrigin}/dashboard/runs/${input.runId}`,
    annotations: input.annotations,
    acceptedPrefix: input.annotations.slice(0, input.acceptedCount),
    terminalStatus: input.terminalStatus,
    terminalConclusion: input.terminalConclusion,
    lifecycleStatus: input.lifecycleStatus,
  };
}

type PatchHook = (context: {
  checkId: number;
  body: Record<string, unknown>;
  batchIndex: number | undefined;
  accept: () => void;
}) => Promise<'respond' | 'lose_after_accept'>;

type Harness = {
  client: CheckRunClient;
  requests: RequestRecord[];
  checks: Map<number, ModeledCheck>;
  acceptedByCheck: Map<number, unknown[]>;
  cleanup: () => Promise<void>;
};

async function createHarness(options: {
  installationId: number;
  onPatch?: PatchHook;
}): Promise<Harness> {
  const directory = await mkdtemp(join(tmpdir(), 'ctr-interleaved-lifecycles-'));
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  });
  const keyPath = join(directory, 'synthetic.pem');
  await writeFile(keyPath, key, { mode: 0o600 });
  vi.stubEnv('CTR_REVIEW_APP_CLIENT_ID', 'synthetic.review.app');
  vi.stubEnv('CTR_REVIEW_APP_PRIVATE_KEY_PATH', keyPath);

  const requests: RequestRecord[] = [];
  const checks = new Map<number, ModeledCheck>();
  const acceptedByCheck = new Map<number, unknown[]>();
  const batchCounts = new Map<number, number>();
  let nextCheckId = 5201;

  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = init?.body
      ? (JSON.parse(String(init.body)) as Record<string, unknown>)
      : undefined;
    // Record protocol data only. Authorization headers and tokens are not retained.
    requests.push({ method, path: `${url.pathname}${url.search}`, ...(body ? { body } : {}) });

    if (
      url.pathname === `/app/installations/${options.installationId}/access_tokens` &&
      method === 'POST'
    ) {
      return Response.json(
        {
          token: 'synthetic-installation-token',
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          permissions: { checks: 'write', metadata: 'read' },
          repositories: [{ id: repositoryId }],
        },
        { status: 201 },
      );
    }

    if (url.pathname === '/repos/owner/repo/check-runs' && method === 'POST') {
      const id = nextCheckId++;
      const created: ModeledCheck = {
        id,
        name: String(body?.name ?? ''),
        head_sha: String(body?.head_sha ?? ''),
        external_id: String(body?.external_id ?? ''),
        details_url: String(body?.details_url ?? ''),
        status: (body?.status as ModeledCheck['status']) ?? 'queued',
        conclusion: null,
        app: { id: appId },
        html_url: `https://github.com/owner/repo/runs/${id}`,
        output: { annotations_count: 0 },
      };
      checks.set(id, created);
      acceptedByCheck.set(id, []);
      batchCounts.set(id, 0);
      return Response.json(created, { status: 201 });
    }

    const match = /^\/repos\/owner\/repo\/check-runs\/(\d+)$/.exec(url.pathname);
    if (match) {
      const id = Number(match[1]);
      const current = checks.get(id);
      if (!current) {
        return Response.json({ message: 'Not Found' }, { status: 404 });
      }
      if (method === 'GET') {
        return Response.json(current);
      }
      if (method === 'PATCH' && body) {
        const output = body.output as { annotations?: unknown[] } | undefined;
        let batchIndex: number | undefined;
        if (output?.annotations) {
          batchIndex = (batchCounts.get(id) ?? 0) + 1;
          batchCounts.set(id, batchIndex);
        }
        const accept = () => {
          if (output?.annotations) {
            const accepted = acceptedByCheck.get(id) ?? [];
            accepted.push(...output.annotations);
            acceptedByCheck.set(id, accepted);
            checks.set(id, {
              ...current,
              details_url: (body.details_url as string | undefined) ?? current.details_url,
              output: { ...output, annotations_count: accepted.length },
            });
          } else {
            checks.set(id, {
              ...current,
              ...(body.status !== undefined
                ? { status: body.status as ModeledCheck['status'] }
                : {}),
              ...(body.conclusion !== undefined
                ? { conclusion: body.conclusion as string | null }
                : {}),
              ...(body.details_url !== undefined ? { details_url: String(body.details_url) } : {}),
              ...(output ? { output } : {}),
            });
          }
        };

        const action = options.onPatch
          ? await options.onPatch({ checkId: id, body, batchIndex, accept })
          : 'respond';
        accept();
        if (action === 'lose_after_accept') {
          throw new TypeError('Simulated lost response after server acceptance');
        }
        const updated = checks.get(id)!;
        return Response.json({ ...updated, app: { id: appId } });
      }
    }

    throw new Error(`Unexpected controlled request: ${method} ${url.pathname}`);
  };

  vi.stubGlobal('fetch', transport);
  const client = createCheckRunClient({
    app: 'review',
    appId,
    installationId: options.installationId,
    repositoryId,
    owner: 'owner',
    repo: 'repo',
  });

  return {
    client,
    requests,
    checks,
    acceptedByCheck,
    cleanup: async () => {
      client.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

let activeHarness: Harness | undefined;

afterEach(async () => {
  await activeHarness?.cleanup();
  activeHarness = undefined;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function assertTranscript(harness: Harness, transcript: RunTranscript) {
  const createRequests = harness.requests.filter(
    (request) =>
      request.method === 'POST' &&
      request.path === '/repos/owner/repo/check-runs' &&
      request.body?.external_id === transcript.externalId,
  );
  expect(createRequests).toHaveLength(1);
  expect(createRequests[0]?.body).toMatchObject({
    name: transcript.name,
    head_sha: transcript.headSha,
    external_id: transcript.externalId,
    details_url: transcript.detailsUrl,
    status: 'queued',
  });

  const checkPath = `/repos/owner/repo/check-runs/${transcript.checkId}`;
  const patchRequests = harness.requests.filter(
    (request) => request.method === 'PATCH' && request.path === checkPath,
  );
  const appendWrites = patchRequests.filter(
    (request) => 'annotations' in ((request.body?.output ?? {}) as object),
  );
  const stateWrites = patchRequests.filter(
    (request) => !('annotations' in ((request.body?.output ?? {}) as object)),
  );
  expect(stateWrites.every((request) => request.body?.details_url === transcript.detailsUrl)).toBe(
    true,
  );
  expect(appendWrites.every((request) => !('details_url' in (request.body ?? {})))).toBe(true);

  const recordedAnnotations = appendWrites.flatMap(
    (request) => (request.body?.output as { annotations: unknown[] }).annotations,
  );
  expect(recordedAnnotations).toEqual(transcript.acceptedPrefix);
  expect(harness.acceptedByCheck.get(transcript.checkId)).toEqual(transcript.acceptedPrefix);

  const stored = harness.checks.get(transcript.checkId);
  expect(stored).toMatchObject({
    id: transcript.checkId,
    name: transcript.name,
    head_sha: transcript.headSha,
    external_id: transcript.externalId,
    details_url: transcript.detailsUrl,
    status: transcript.terminalStatus,
    conclusion: transcript.terminalConclusion,
  });
}

describe('interleaved aggregate check lifecycles sharing one check client', () => {
  it('keeps identity, annotations and conclusions isolated across interleaved runs', async () => {
    const aBatch1Entered = createBarrier();
    const releaseABatch1 = createBarrier();
    const bStartEntered = createBarrier();
    const releaseBStart = createBarrier();
    const aBatch2Entered = createBarrier();
    const releaseABatch2 = createBarrier();
    const bCompleteEntered = createBarrier();
    const releaseBComplete = createBarrier();
    const aBatch3Entered = createBarrier();
    const releaseABatch3 = createBarrier();

    activeHarness = await createHarness({
      installationId: 42,
      onPatch: async ({ checkId, body, batchIndex }) => {
        if (checkId === 5201 && batchIndex === 1) {
          aBatch1Entered.release();
          await releaseABatch1.promise;
        } else if (checkId === 5202 && body.status === 'in_progress') {
          bStartEntered.release();
          await releaseBStart.promise;
        } else if (checkId === 5201 && batchIndex === 2) {
          aBatch2Entered.release();
          await releaseABatch2.promise;
        } else if (checkId === 5202 && body.status === 'completed') {
          bCompleteEntered.release();
          await releaseBComplete.promise;
        } else if (checkId === 5201 && batchIndex === 3) {
          aBatch3Entered.release();
          await releaseABatch3.promise;
        }
        return 'respond';
      },
    });

    const runAId = 'interleaved-run-a';
    const runBId = 'interleaved-run-b';
    const runAAnnotations = makeAnnotations('run-a', 107);
    const runBAnnotations: readonly CheckRunAnnotation[] = [];

    const lifecycleA = createAggregateCheckLifecycle(activeHarness.client, {
      runId: runAId,
      headSha: head,
      dashboardOrigin,
      now: timestamp,
    });
    const lifecycleB = createAggregateCheckLifecycle(activeHarness.client, {
      runId: runBId,
      headSha: head,
      dashboardOrigin,
      now: timestamp,
    });

    const queuedA = await lifecycleA.queue();
    const queuedB = await lifecycleB.queue();
    expect(queuedA.id).toBe(5201);
    expect(queuedB.id).toBe(5202);
    expect(queuedA.headSha).toBe(head);
    expect(queuedB.headSha).toBe(head);
    expect(queuedA.name).toBe(AGGREGATE_CHECK_NAME);
    expect(queuedB.name).toBe(AGGREGATE_CHECK_NAME);

    await lifecycleA.start();

    const completeA = lifecycleA.complete({
      runId: runAId,
      check: makeComposedCheck('failure', 'Run A findings', 'Run A summary', 'Run A text'),
      annotations: runAAnnotations,
    });
    await aBatch1Entered.promise;

    const startB = lifecycleB.start();
    releaseABatch1.release();
    await bStartEntered.promise;

    releaseBStart.release();
    await startB;
    await aBatch2Entered.promise;

    const completeB = lifecycleB.complete({
      runId: runBId,
      check: makeComposedCheck('success', 'Run B clean', 'Run B summary', 'Run B text'),
      annotations: runBAnnotations,
    });
    releaseABatch2.release();
    await bCompleteEntered.promise;

    releaseBComplete.release();
    const completedB = await completeB;
    await aBatch3Entered.promise;

    releaseABatch3.release();
    const completedA = await completeA;

    const transcriptA = makeTranscript({
      runId: runAId,
      checkId: 5201,
      annotations: runAAnnotations,
      acceptedCount: 107,
      terminalStatus: 'completed',
      terminalConclusion: 'failure',
      lifecycleStatus: 'completed',
    });
    const transcriptB = makeTranscript({
      runId: runBId,
      checkId: 5202,
      annotations: runBAnnotations,
      acceptedCount: 0,
      terminalStatus: 'completed',
      terminalConclusion: 'success',
      lifecycleStatus: 'completed',
    });

    expect(completedA).toMatchObject({
      id: transcriptA.checkId,
      name: transcriptA.name,
      headSha: transcriptA.headSha,
      externalId: transcriptA.externalId,
      detailsUrl: transcriptA.detailsUrl,
      status: transcriptA.terminalStatus,
      conclusion: transcriptA.terminalConclusion,
    });
    expect(completedB).toMatchObject({
      id: transcriptB.checkId,
      name: transcriptB.name,
      headSha: transcriptB.headSha,
      externalId: transcriptB.externalId,
      detailsUrl: transcriptB.detailsUrl,
      status: transcriptB.terminalStatus,
      conclusion: transcriptB.terminalConclusion,
    });

    const patchOrder = activeHarness.requests
      .filter((request) => request.method === 'PATCH')
      .map((request) => {
        const output = request.body?.output as { annotations?: unknown[] } | undefined;
        if (output?.annotations) {
          return `${request.path}:annotations:${output.annotations.length}`;
        }
        return `${request.path}:status:${String(request.body?.status)}`;
      });
    expect(patchOrder).toEqual([
      '/repos/owner/repo/check-runs/5201:status:in_progress',
      '/repos/owner/repo/check-runs/5201:annotations:50',
      '/repos/owner/repo/check-runs/5202:status:in_progress',
      '/repos/owner/repo/check-runs/5201:annotations:50',
      '/repos/owner/repo/check-runs/5202:status:completed',
      '/repos/owner/repo/check-runs/5201:annotations:7',
      '/repos/owner/repo/check-runs/5201:status:completed',
    ]);

    assertTranscript(activeHarness, transcriptA);
    assertTranscript(activeHarness, transcriptB);
    expect(await activeHarness.client.get(5201)).toMatchObject({
      id: transcriptA.checkId,
      externalId: transcriptA.externalId,
      detailsUrl: transcriptA.detailsUrl,
      status: 'completed',
      conclusion: 'failure',
    });
    expect(await activeHarness.client.get(5202)).toMatchObject({
      id: transcriptB.checkId,
      externalId: transcriptB.externalId,
      detailsUrl: transcriptB.detailsUrl,
      status: 'completed',
      conclusion: 'success',
    });
  }, 45_000);

  it('marks only the lifecycle whose accepted annotation response is lost as uncertain', async () => {
    const aBatch1Entered = createBarrier();
    const releaseABatch1 = createBarrier();
    const bStartEntered = createBarrier();
    const releaseBStart = createBarrier();
    const aBatch2Entered = createBarrier();
    const releaseABatch2 = createBarrier();
    const bCompleteEntered = createBarrier();
    const releaseBComplete = createBarrier();

    activeHarness = await createHarness({
      installationId: 43,
      onPatch: async ({ checkId, body, batchIndex }) => {
        if (checkId === 5201 && batchIndex === 1) {
          aBatch1Entered.release();
          await releaseABatch1.promise;
        } else if (checkId === 5202 && body.status === 'in_progress') {
          bStartEntered.release();
          await releaseBStart.promise;
        } else if (checkId === 5201 && batchIndex === 2) {
          aBatch2Entered.release();
          await releaseABatch2.promise;
          return 'lose_after_accept';
        } else if (checkId === 5202 && body.status === 'completed') {
          bCompleteEntered.release();
          await releaseBComplete.promise;
        }
        return 'respond';
      },
    });

    const runAId = 'interleaved-loss-a';
    const runBId = 'interleaved-loss-b';
    const runAAnnotations = makeAnnotations('loss-a', 107);
    const runBAnnotations: readonly CheckRunAnnotation[] = [];

    const lifecycleA = createAggregateCheckLifecycle(activeHarness.client, {
      runId: runAId,
      headSha: head,
      dashboardOrigin,
      now: timestamp,
    });
    const lifecycleB = createAggregateCheckLifecycle(activeHarness.client, {
      runId: runBId,
      headSha: head,
      dashboardOrigin,
      now: timestamp,
    });

    await lifecycleA.queue();
    await lifecycleB.queue();
    await lifecycleA.start();

    const completeA = lifecycleA.complete({
      runId: runAId,
      check: makeComposedCheck('failure', 'Run A findings', 'Run A summary', 'Run A text'),
      annotations: runAAnnotations,
    });
    await aBatch1Entered.promise;

    const startB = lifecycleB.start();
    releaseABatch1.release();
    await bStartEntered.promise;

    releaseBStart.release();
    await startB;
    await aBatch2Entered.promise;

    const completeB = lifecycleB.complete({
      runId: runBId,
      check: makeComposedCheck('success', 'Run B clean', 'Run B summary', 'Run B text'),
      annotations: runBAnnotations,
    });
    releaseABatch2.release();

    await expect(completeA).rejects.toMatchObject({
      name: CheckRunError.name,
      reason: 'transport',
    });

    await bCompleteEntered.promise;
    releaseBComplete.release();
    const completedB = await completeB;

    const transcriptA = makeTranscript({
      runId: runAId,
      checkId: 5201,
      annotations: runAAnnotations,
      acceptedCount: 100,
      terminalStatus: 'in_progress',
      terminalConclusion: null,
      lifecycleStatus: 'update_uncertain',
    });
    const transcriptB = makeTranscript({
      runId: runBId,
      checkId: 5202,
      annotations: runBAnnotations,
      acceptedCount: 0,
      terminalStatus: 'completed',
      terminalConclusion: 'success',
      lifecycleStatus: 'completed',
    });

    expect(lifecycleA.status).toBe(transcriptA.lifecycleStatus);
    expect(lifecycleB.status).toBe(transcriptB.lifecycleStatus);
    expect(completedB).toMatchObject({
      id: transcriptB.checkId,
      externalId: transcriptB.externalId,
      detailsUrl: transcriptB.detailsUrl,
      status: transcriptB.terminalStatus,
      conclusion: transcriptB.terminalConclusion,
    });

    const patchOrder = activeHarness.requests
      .filter((request) => request.method === 'PATCH')
      .map((request) => {
        const output = request.body?.output as { annotations?: unknown[] } | undefined;
        if (output?.annotations) {
          return `${request.path}:annotations:${output.annotations.length}`;
        }
        return `${request.path}:status:${String(request.body?.status)}`;
      });
    expect(patchOrder).toEqual([
      '/repos/owner/repo/check-runs/5201:status:in_progress',
      '/repos/owner/repo/check-runs/5201:annotations:50',
      '/repos/owner/repo/check-runs/5202:status:in_progress',
      '/repos/owner/repo/check-runs/5201:annotations:50',
      '/repos/owner/repo/check-runs/5202:status:completed',
    ]);

    assertTranscript(activeHarness, transcriptA);
    assertTranscript(activeHarness, transcriptB);

    const requestCountBeforeBlocked = activeHarness.requests.length;
    await expect(
      lifecycleA.complete({
        runId: runAId,
        check: makeComposedCheck('failure', 'Run A findings', 'Run A summary', 'Run A text'),
      }),
    ).rejects.toThrow(CheckRunLifecycleError);
    await expect(
      activeHarness.client.update(5201, {
        status: 'completed',
        conclusion: 'failure',
        completed_at: '2026-12-31T12:00:00.000Z',
        details_url: transcriptA.detailsUrl,
        output: { title: 'Retry', summary: 'Blocked', text: '' },
      }),
    ).rejects.toMatchObject({ name: CheckRunError.name, reason: 'uncertain' });
    expect(activeHarness.requests).toHaveLength(requestCountBeforeBlocked);

    expect(await activeHarness.client.get(5201)).toMatchObject({
      id: transcriptA.checkId,
      externalId: transcriptA.externalId,
      detailsUrl: transcriptA.detailsUrl,
      status: 'in_progress',
      conclusion: null,
    });
    expect(await activeHarness.client.get(5202)).toMatchObject({
      id: transcriptB.checkId,
      externalId: transcriptB.externalId,
      detailsUrl: transcriptB.detailsUrl,
      status: 'completed',
      conclusion: 'success',
    });
  }, 45_000);
});
