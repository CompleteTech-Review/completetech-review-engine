import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCheckRunClient, type CheckRunClient } from '@ctr/github-app';
import {
  AGGREGATE_CHECK_NAME,
  createAggregateCheckLifecycle,
  type CheckRunRecord,
  type CheckRunStatus,
} from '@ctr/review';

// Offline proof of recovery across multiple aggregate lifecycle instances using
// the real check-run client and an in-memory `fetch` transport. No network, no
// product credential, no live GitHub write and no persistent scheduler is used.
const head = 'a'.repeat(40);
const conflictingHead = 'b'.repeat(40);
const runId = 'restart-through-completion';
const expectedExternalId = `run:${runId}`;
const dashboardOrigin = 'https://app.example.test';
const detailsUrl = `${dashboardOrigin}/dashboard/runs/${runId}`;
const tokenPath = '/app/installations/42/access_tokens';
const checksPath = '/repos/owner/repo/check-runs';
const checkPath = `${checksPath}/5001`;
const expectedConclusion = 'action_required' as const;

type SentRequest = {
  method: string;
  path: string;
  status?: unknown;
  headSha?: unknown;
  externalId?: unknown;
  detailsUrl?: unknown;
  conclusion?: unknown;
};

let directory: string;
let sent: SentRequest[];
let remote: Record<string, unknown> | undefined;
let client: CheckRunClient;
let dropInProgressResponse: boolean;
let dropCompletionResponse: boolean;

function recordIdentityMatches(
  record: CheckRunRecord,
  expected: { id: number; headSha: string; externalId: string; detailsUrl: string },
): boolean {
  return (
    record.id === expected.id &&
    record.name === AGGREGATE_CHECK_NAME &&
    record.headSha === expected.headSha &&
    record.externalId === expected.externalId &&
    record.detailsUrl === expected.detailsUrl
  );
}

/**
 * Fixture-local reconciliation decision: only reconstruct a fresh lifecycle when
 * the remote readback matches the original check identity and URL.
 */
async function reconcileFromRemote(
  reader: CheckRunClient,
  id: number,
): Promise<{ record: CheckRunRecord; status: CheckRunStatus } | undefined> {
  const record = await reader.get(id);
  if (
    !recordIdentityMatches(record, {
      id,
      headSha: head,
      externalId: expectedExternalId,
      detailsUrl,
    })
  ) {
    return undefined;
  }
  return { record, status: record.status };
}

function newLifecycle(existing?: { id: number; status: CheckRunStatus }) {
  return createAggregateCheckLifecycle(client, {
    runId,
    headSha: head,
    dashboardOrigin,
    ...(existing ? { existing } : {}),
    now: () => new Date('2026-12-30T12:00:00.000Z'),
  });
}

function completionPayload() {
  return {
    runId,
    check: {
      name: AGGREGATE_CHECK_NAME,
      head_sha: head,
      status: 'completed' as const,
      conclusion: expectedConclusion,
      output: {
        title: 'Review complete',
        summary: 'Completed after recovering lost start and completion responses.',
        text: 'Offline restart-through-completion check run.',
      },
    },
  };
}

function requestSummary() {
  return sent.map((entry) =>
    entry.status
      ? `${entry.method} ${entry.path} (${String(entry.status)})`
      : `${entry.method} ${entry.path}`,
  );
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ctr-check-restart-completion-'));
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  });
  const keyPath = join(directory, 'synthetic.pem');
  await writeFile(keyPath, key, { mode: 0o600 });
  vi.stubEnv('CTR_REVIEW_APP_CLIENT_ID', 'synthetic.review.app');
  vi.stubEnv('CTR_REVIEW_APP_PRIVATE_KEY_PATH', keyPath);

  sent = [];
  remote = undefined;
  dropInProgressResponse = false;
  dropCompletionResponse = false;

  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = init?.body
      ? (JSON.parse(String(init.body)) as Record<string, unknown>)
      : undefined;
    // Record only route and non-secret payload metadata; never store auth headers.
    sent.push({
      method,
      path: `${url.pathname}${url.search}`,
      ...(body?.status !== undefined ? { status: body.status } : {}),
      ...(body?.head_sha !== undefined ? { headSha: body.head_sha } : {}),
      ...(body?.external_id !== undefined ? { externalId: body.external_id } : {}),
      ...(body?.details_url !== undefined ? { detailsUrl: body.details_url } : {}),
      ...(body?.conclusion !== undefined ? { conclusion: body.conclusion } : {}),
    });

    if (url.pathname === tokenPath && method === 'POST') {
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

    if (url.pathname === checksPath && method === 'POST') {
      remote = {
        id: 5001,
        conclusion: null,
        app: { id: 900 },
        html_url: 'https://github.com/owner/repo/runs/5001',
        output: { annotations_count: 0 },
        ...body,
      };
      return Response.json(remote, { status: 201 });
    }

    if (url.pathname === checkPath && method === 'GET') {
      return Response.json(remote);
    }

    if (url.pathname === checkPath && method === 'PATCH') {
      remote = { ...remote, ...body, app: { id: 900 } };
      if (dropInProgressResponse && body?.status === 'in_progress') {
        throw new Error('simulated lost response after remote in_progress commit');
      }
      if (dropCompletionResponse && body?.status === 'completed') {
        throw new Error('simulated lost response after remote completed commit');
      }
      return Response.json(remote);
    }

    throw new Error(`Unexpected fixture request: ${method} ${url.pathname}`);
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

vi.setConfig({ testTimeout: 30_000 });

describe('aggregate check restart through completion', () => {
  it('recovers from lost in_progress and completed responses across lifecycle instances', async () => {
    // Lifecycle instance 1: create queued record, commit in_progress remotely, lose response.
    const first = newLifecycle();
    const queued = await first.queue();
    expect(queued).toMatchObject({
      id: 5001,
      name: AGGREGATE_CHECK_NAME,
      headSha: head,
      externalId: expectedExternalId,
      detailsUrl,
      status: 'queued',
      conclusion: null,
    });

    dropInProgressResponse = true;
    await expect(first.start()).rejects.toThrow('Check run request failed: transport');
    expect(first.status).toBe('update_uncertain');

    const sentAfterLostStart = sent.length;
    await expect(first.start()).rejects.toThrow('check run update requires reconciliation');
    await expect(first.complete(completionPayload())).rejects.toThrow(
      'check run update requires reconciliation',
    );
    expect(sent).toHaveLength(sentAfterLostStart);

    // Reconcile from confirmed remote state before constructing lifecycle instance 2.
    const afterStart = await reconcileFromRemote(client, 5001);
    expect(afterStart).toBeDefined();
    expect(afterStart!.record).toMatchObject({
      id: 5001,
      name: AGGREGATE_CHECK_NAME,
      headSha: head,
      externalId: expectedExternalId,
      detailsUrl,
      status: 'in_progress',
      conclusion: null,
    });

    // Lifecycle instance 2: reconstruct at in_progress, commit completed remotely, lose response.
    const second = newLifecycle({ id: afterStart!.record.id, status: afterStart!.status });
    expect(second.checkRunId).toBe(5001);
    expect(second.status).toBe('in_progress');

    dropCompletionResponse = true;
    await expect(second.complete(completionPayload())).rejects.toThrow(
      'Check run request failed: transport',
    );
    expect(second.status).toBe('update_uncertain');

    const sentAfterLostCompletion = sent.length;
    await expect(second.start()).rejects.toThrow('check run update requires reconciliation');
    await expect(second.complete(completionPayload())).rejects.toThrow(
      'check run update requires reconciliation',
    );
    expect(sent).toHaveLength(sentAfterLostCompletion);

    // Final readback verifies the single terminal record with original dashboard URL and conclusion.
    const terminal = await reconcileFromRemote(client, 5001);
    expect(terminal).toBeDefined();
    expect(terminal!.record).toMatchObject({
      id: 5001,
      name: AGGREGATE_CHECK_NAME,
      headSha: head,
      externalId: expectedExternalId,
      detailsUrl,
      status: 'completed',
      conclusion: expectedConclusion,
    });

    // Lifecycle instance 3 reconstructed at completed refuses further transitions with zero writes.
    const third = newLifecycle({ id: terminal!.record.id, status: terminal!.status });
    const sentAtTerminal = sent.length;
    await expect(third.queue()).rejects.toThrow('check run cannot move from completed to queued');
    await expect(third.start()).rejects.toThrow(
      'check run cannot move from completed to in_progress',
    );
    await expect(third.complete(completionPayload())).rejects.toThrow(
      'check run cannot move from completed to completed',
    );
    expect(sent).toHaveLength(sentAtTerminal);

    // Exact request order, one create, stable head and external ID, and no duplicate updates.
    expect(requestSummary()).toEqual([
      `POST ${tokenPath}`,
      `POST ${checksPath} (queued)`,
      `GET ${checkPath}`,
      `PATCH ${checkPath} (in_progress)`,
      `GET ${checkPath}`,
      `GET ${checkPath}`,
      `PATCH ${checkPath} (completed)`,
      `GET ${checkPath}`,
    ]);

    const creates = sent.filter((entry) => entry.method === 'POST' && entry.path === checksPath);
    const starts = sent.filter(
      (entry) =>
        entry.method === 'PATCH' && entry.path === checkPath && entry.status === 'in_progress',
    );
    const completions = sent.filter(
      (entry) =>
        entry.method === 'PATCH' && entry.path === checkPath && entry.status === 'completed',
    );
    expect(creates).toHaveLength(1);
    expect(starts).toHaveLength(1);
    expect(completions).toHaveLength(1);
    expect(creates[0]).toMatchObject({
      headSha: head,
      externalId: expectedExternalId,
      detailsUrl,
    });
    expect(starts[0]).toMatchObject({ detailsUrl });
    expect(completions[0]).toMatchObject({ detailsUrl, conclusion: expectedConclusion });
  });

  it.each([
    ['conflicting head SHA', { head_sha: conflictingHead }],
    ['conflicting external ID', { external_id: `${expectedExternalId}-other` }],
  ])('prevents further writes when remote identity has a %s', async (_label, patch) => {
    const first = newLifecycle();
    await first.queue();

    dropInProgressResponse = true;
    await expect(first.start()).rejects.toThrow('Check run request failed: transport');
    expect(first.status).toBe('update_uncertain');

    // Simulate a conflicting remote record discovered during reconciliation.
    remote = { ...remote, ...patch };
    const reconciled = await reconcileFromRemote(client, 5001);
    expect(reconciled).toBeUndefined();

    // Even if a caller bypassed the fixture check and resumed from stale local state,
    // the lifecycle preflight GET rejects the mismatch and sends no completion PATCH.
    const second = newLifecycle({ id: 5001, status: 'in_progress' });
    await expect(second.complete(completionPayload())).rejects.toThrow(
      'check run response does not match in_progress',
    );
    expect(second.status).toBe('in_progress');

    expect(requestSummary()).toEqual([
      `POST ${tokenPath}`,
      `POST ${checksPath} (queued)`,
      `GET ${checkPath}`,
      `PATCH ${checkPath} (in_progress)`,
      `GET ${checkPath}`,
      `GET ${checkPath}`,
    ]);
    expect(
      sent.filter((entry) => entry.method === 'POST' && entry.path === checksPath),
    ).toHaveLength(1);
    expect(
      sent.filter(
        (entry) =>
          entry.method === 'PATCH' && entry.path === checkPath && entry.status === 'in_progress',
      ),
    ).toHaveLength(1);
    expect(
      sent.filter(
        (entry) =>
          entry.method === 'PATCH' && entry.path === checkPath && entry.status === 'completed',
      ),
    ).toHaveLength(0);
  });
});
