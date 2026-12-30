import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCheckRunClient } from '@ctr/github-app';
import { AGGREGATE_CHECK_NAME, createPerAgentChecks } from '@ctr/review';

// Offline proof joining createPerAgentChecks to the repository-bound createCheckRunClient
// via an in-memory `fetch`. No network, no product credential and no GitHub host is used.
const head = 'a'.repeat(40);
const runId = 'run-1';
const origin = 'https://app.example.test';
const detailsUrl = `${origin}/dashboard/runs/${runId}`;
const tokenUrl = 'https://api.github.com/app/installations/42/access_tokens';
const checksUrl = 'https://api.github.com/repos/owner/repo/check-runs';

type Sent = { method: string; url: string; body: Record<string, unknown> | undefined };

let dir: string;
let sent: Sent[];
let nextCheckId: number;
let tamperOnCreate: number | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'optional-check-client-fixture-'));
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  });
  await writeFile(join(dir, 'fixture.pem'), key);
  vi.stubEnv('CTR_REVIEW_APP_CLIENT_ID', 'synthetic');
  vi.stubEnv('CTR_REVIEW_APP_PRIVATE_KEY_PATH', join(dir, 'fixture.pem'));
  sent = [];
  nextCheckId = 7001;
  tamperOnCreate = undefined;
  let checkCreateCount = 0;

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
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          permissions: { checks: 'write', metadata: 'read' },
          repositories: [{ id: 123 }],
        },
        { status: 201 },
      );
    }

    if (url === checksUrl && method === 'POST') {
      checkCreateCount += 1;
      const record = {
        id: nextCheckId++,
        head_sha: head,
        conclusion: null,
        app: { id: 900 },
        html_url: 'https://github.com/x',
        ...body,
        ...(tamperOnCreate === checkCreateCount ? { head_sha: 'b'.repeat(40) } : {}),
      };
      return Response.json(record, { status: 201 });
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

// The shared write queue spaces writes, so each test takes seconds in real time.
vi.setConfig({ testTimeout: 30_000 });

describe('per-agent check creation through the check-run client', () => {
  it('sends no transport calls for default or disabled configurations', async () => {
    const client = newClient();
    try {
      const specialists = [
        { agentId: 'alpha', status: 'completed' as const },
        { agentId: 'skipped', status: 'skipped' as const },
      ];
      expect(
        await createPerAgentChecks(client, {
          runId,
          headSha: head,
          dashboardOrigin: origin,
          specialists,
        }).create(),
      ).toEqual([]);
      expect(
        await createPerAgentChecks(client, {
          enabled: false,
          runId,
          headSha: head,
          dashboardOrigin: origin,
          specialists,
        }).create(),
      ).toEqual([]);
      expect(sent).toEqual([]);
    } finally {
      client.close();
    }
  });

  it('creates one queued check per completed specialist and none for skipped, failed or missing', async () => {
    const client = newClient();
    try {
      const creation = createPerAgentChecks(client, {
        enabled: true,
        runId,
        headSha: head,
        dashboardOrigin: origin,
        specialists: [
          { agentId: 'alpha', status: 'completed' },
          { agentId: 'skip', status: 'skipped' },
          { agentId: 'fail', status: 'failed' },
          { agentId: 'miss', status: 'missing' },
          { agentId: 'beta', status: 'completed' },
        ],
      });

      const created = await creation.create();
      expect(creation.uncertainAgentId).toBeUndefined();
      expect(created).toEqual([
        {
          agentId: 'alpha',
          check: {
            id: 7001,
            name: `${AGGREGATE_CHECK_NAME} / alpha`,
            headSha: head,
            externalId: `run:${runId}:agent:alpha`,
            status: 'queued',
            conclusion: null,
            detailsUrl,
          },
        },
        {
          agentId: 'beta',
          check: {
            id: 7002,
            name: `${AGGREGATE_CHECK_NAME} / beta`,
            headSha: head,
            externalId: `run:${runId}:agent:beta`,
            status: 'queued',
            conclusion: null,
            detailsUrl,
          },
        },
      ]);

      const writes = sent.filter((request) => request.url !== tokenUrl);
      expect(writes.map((request) => `${request.method} ${request.url}`)).toEqual([
        `POST ${checksUrl}`,
        `POST ${checksUrl}`,
      ]);
      expect(writes.map((request) => request.body)).toEqual([
        {
          name: `${AGGREGATE_CHECK_NAME} / alpha`,
          head_sha: head,
          status: 'queued',
          external_id: `run:${runId}:agent:alpha`,
          details_url: detailsUrl,
        },
        {
          name: `${AGGREGATE_CHECK_NAME} / beta`,
          head_sha: head,
          status: 'queued',
          external_id: `run:${runId}:agent:beta`,
          details_url: detailsUrl,
        },
      ]);
      expect(new Set(writes.map((request) => request.body?.external_id)).size).toBe(2);
      expect(writes.every((request) => request.body?.conclusion === undefined)).toBe(true);
      expect(writes.every((request) => request.body?.head_sha === head)).toBe(true);
      expect(writes.every((request) => request.body?.details_url === detailsUrl)).toBe(true);
    } finally {
      client.close();
    }
  });

  it('retains the first confirmation and halts without retrying when the second acknowledgment is inconsistent', async () => {
    tamperOnCreate = 2;
    const client = newClient();
    try {
      const creation = createPerAgentChecks(client, {
        enabled: true,
        runId,
        headSha: head,
        dashboardOrigin: origin,
        specialists: [
          { agentId: 'alpha', status: 'completed' },
          { agentId: 'beta', status: 'completed' },
          { agentId: 'gamma', status: 'completed' },
        ],
      });

      await expect(creation.create()).rejects.toMatchObject({ reason: 'response' });
      expect(creation.created).toEqual([
        {
          agentId: 'alpha',
          check: {
            id: 7001,
            name: `${AGGREGATE_CHECK_NAME} / alpha`,
            headSha: head,
            externalId: `run:${runId}:agent:alpha`,
            status: 'queued',
            conclusion: null,
            detailsUrl,
          },
        },
      ]);
      expect(creation.uncertainAgentId).toBe('beta');

      const writes = sent.filter((request) => request.url !== tokenUrl);
      expect(writes.map((request) => `${request.method} ${request.url}`)).toEqual([
        `POST ${checksUrl}`,
        `POST ${checksUrl}`,
      ]);
      expect(writes.map((request) => request.body?.external_id)).toEqual([
        `run:${runId}:agent:alpha`,
        `run:${runId}:agent:beta`,
      ]);

      const requestsBeforeRetry = sent.length;
      await expect(creation.create()).rejects.toMatchObject({ reason: 'transition' });
      expect(sent).toHaveLength(requestsBeforeRetry);
    } finally {
      client.close();
    }
  });
});
